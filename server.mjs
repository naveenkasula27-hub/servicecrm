import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {createReadStream,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname,join,normalize} from 'node:path';
import {newWorkspace,passwordValid} from './lib/local-store.mjs';
import {initializeStore,readStore,storageMode,writeStore} from './lib/store.mjs';

const root=join(process.cwd(),'dist');
const port=Number(process.env.PORT||4173);
const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8'};
const required=['RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET','SERVICECRM_ADMIN_TOKEN'];
const configured=()=>required.every(key=>Boolean(process.env[key]));
const raw=req=>new Promise((resolve,reject)=>{const chunks=[];req.on('data',chunk=>{if(chunks.reduce((n,x)=>n+x.length,0)+chunk.length>1_000_000){reject(Object.assign(Error('Request too large'),{status:413}));req.destroy()}else chunks.push(chunk)});req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject)});
const json=(res,status,payload)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(payload))};
const admin=req=>req.headers.authorization===`Bearer ${process.env.SERVICECRM_ADMIN_TOKEN}`;
const cookies=req=>Object.fromEntries(String(req.headers.cookie||'').split(';').map(part=>part.trim().split('=').map(decodeURIComponent)).filter(pair=>pair.length===2));
const tokenHash=token=>createHash('sha256').update(token).digest('hex');
async function session(req){
  const token=cookies(req).servicecrm_session;
  if(!token)return null;
  const store=await readStore();
  const saved=(store.sessions||[]).find(row=>row.tokenHash===tokenHash(token)&&new Date(row.expiresAt)>new Date());
  if(!saved)return null;
  const user=store.users.find(row=>row.id===saved.userId);
  return user?{userId:user.id,workspaceId:user.workspaceId,role:user.role,email:user.email}:null;
}
async function requireSession(req){const current=await session(req);if(!current)throw Object.assign(Error('Sign in first.'),{status:401});return current}
async function setSession(res,user){
  const token=randomBytes(32).toString('base64url'),store=await readStore(),expiresAt=new Date(Date.now()+8*3600_000).toISOString();
  store.sessions=(store.sessions||[]).filter(row=>new Date(row.expiresAt)>new Date());
  store.sessions.push({tokenHash:tokenHash(token),userId:user.id,expiresAt});
  await writeStore(store);
  res.setHeader('Set-Cookie',`servicecrm_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`);
}
function signature(value,secret){return createHmac('sha256',secret).update(value).digest('hex')}
function same(a,b){try{const left=Buffer.from(a,'hex'),right=Buffer.from(b,'hex');return left.length===right.length&&timingSafeEqual(left,right)}catch{return false}}

async function createOrder(req,res){
  if(!configured())return json(res,503,{error:'Razorpay is not configured. Add test credentials to .env.local.'});
  if(!admin(req))return json(res,401,{error:'Authenticate this server-side request first.'});
  const body=JSON.parse((await raw(req)).toString('utf8')||'{}');
  const amount=Number(body.amountPaise);
  if(!Number.isInteger(amount)||amount<100||amount>100_000_000)return json(res,400,{error:'Use a whole amount in paise between 100 and 100,000,000.'});
  const receipt=String(body.receipt||`servicecrm_${randomUUID()}`).replace(/[^A-Za-z0-9_\-]/g,'').slice(0,40);
  const auth=Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response=await fetch('https://api.razorpay.com/v1/orders',{method:'POST',headers:{Authorization:`Basic ${auth}`,'Content-Type':'application/json'},body:JSON.stringify({amount,currency:'INR',receipt,notes:body.notes||{source:'ServiceCRM'}})});
  const order=await response.json();
  if(!response.ok)return json(res,502,{error:'Razorpay rejected the order request.',details:order.error?.description||'Unknown provider error'});
  return json(res,201,{orderId:order.id,amount:order.amount,currency:order.currency,keyId:process.env.RAZORPAY_KEY_ID,receipt:order.receipt});
}

async function webhook(req,res){
  if(!process.env.RAZORPAY_WEBHOOK_SECRET)return json(res,503,{error:'Webhook secret is not configured.'});
  const body=await raw(req);
  const received=req.headers['x-razorpay-signature'];
  if(typeof received!=='string'||!same(signature(body,process.env.RAZORPAY_WEBHOOK_SECRET),received))return json(res,401,{error:'Invalid webhook signature.'});
  const event=JSON.parse(body.toString('utf8'));
  // Persist this event to the payment record after the CRM database is connected.
  console.log(JSON.stringify({event:event.event,paymentId:event.payload?.payment?.entity?.id,receivedAt:new Date().toISOString()}));
  return json(res,200,{ok:true});
}

async function setup(req,res){const store=await readStore();if(store.users.length)return json(res,409,{error:'ServiceCRM is already set up. Sign in instead.'});const input=JSON.parse((await raw(req)).toString('utf8')||'{}');const created=newWorkspace(input);store.users.push(created.user);store.workspaces.push(created.workspace);store.records[created.workspaceId]=created.records;await writeStore(store);await setSession(res,created.user);return json(res,201,{workspace:created.workspace,user:{email:created.user.email,role:created.user.role}})}
async function login(req,res){const input=JSON.parse((await raw(req)).toString('utf8')||'{}');const store=await readStore();const user=store.users.find(row=>row.email===String(input.email||'').trim().toLowerCase());if(!user||!passwordValid(String(input.password||''),user.passwordHash))return json(res,401,{error:'Email or password was not accepted.'});await setSession(res,user);return json(res,200,{email:user.email,role:user.role})}
async function data(req,res){const current=await requireSession(req),store=await readStore();if(req.method==='GET')return json(res,200,store.records[current.workspaceId]||{});const payload=JSON.parse((await raw(req)).toString('utf8')||'{}');if(!payload.workspace||!Array.isArray(payload.leads)||!Array.isArray(payload.bookings)||!Array.isArray(payload.payments))return json(res,400,{error:'Invalid CRM record payload.'});store.records[current.workspaceId]=payload;await writeStore(store);return json(res,200,{ok:true})}

export async function handler(req,res){try{
  await initializeStore();
  const url=new URL(req.url,`http://${req.headers.host}`);
  const forwarded=url.searchParams.get('__servicecrm_path');
  const pathname=forwarded===null?url.pathname:`/${forwarded}`.replace(/^\/+/,'/');
  if(req.method==='POST'&&pathname==='/api/setup')return await setup(req,res);
  if(req.method==='POST'&&pathname==='/api/session')return await login(req,res);
  if(req.method==='DELETE'&&pathname==='/api/session'){const token=cookies(req).servicecrm_session,store=await readStore();store.sessions=(store.sessions||[]).filter(row=>row.tokenHash!==tokenHash(token));await writeStore(store);res.setHeader('Set-Cookie','servicecrm_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');return json(res,200,{ok:true})}
  if((req.method==='GET'||req.method==='PUT')&&pathname==='/api/data')return await data(req,res);
  if(req.method==='GET'&&pathname==='/api/me'){const current=await session(req);return json(res,200,{authenticated:Boolean(current),user:current?{email:current.email,role:current.role}:null})}
  if(req.method==='POST'&&pathname==='/api/payments/razorpay/order')return await createOrder(req,res);
  if(req.method==='POST'&&pathname==='/api/payments/razorpay/webhook')return await webhook(req,res);
  if(req.method==='GET'&&pathname==='/api/payments/razorpay/status')return json(res,200,{configured:configured(),currency:'INR',provider:'Razorpay'});
  if(req.method!=='GET')return json(res,405,{error:'Method not allowed.'});
  const requestPath=pathname==='/'?'index.html':pathname.slice(1);
  const file=normalize(join(root,requestPath));
  if(!file.startsWith(root)||!existsSync(file))return json(res,404,{error:'Not found.'});
  res.writeHead(200,{'Content-Type':type[extname(file)]||'application/octet-stream'});createReadStream(file).pipe(res);
}catch(error){json(res,error.status||500,{error:error.message||'Server error'})}}

export default handler;

if(!process.env.VERCEL){
  initializeStore()
    .then(()=>createServer(handler).listen(port,()=>console.log(`ServiceCRM (${storageMode()} storage): http://localhost:${port}`)))
    .catch(error=>{
      console.error('ServiceCRM could not connect to MongoDB. Check MONGODB_URI and Atlas Network Access.');
      console.error(error.message);
      process.exitCode=1;
    });
}
