import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {createReadStream,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname,join,normalize} from 'node:path';

const root=join(process.cwd(),'dist');
const port=Number(process.env.PORT||4173);
const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8'};
const required=['RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET','SERVICECRM_ADMIN_TOKEN'];
const configured=()=>required.every(key=>Boolean(process.env[key]));
const raw=req=>new Promise((resolve,reject)=>{const chunks=[];req.on('data',chunk=>{if(chunks.reduce((n,x)=>n+x.length,0)+chunk.length>1_000_000){reject(Object.assign(Error('Request too large'),{status:413}));req.destroy()}else chunks.push(chunk)});req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject)});
const json=(res,status,payload)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(payload))};
const admin=req=>req.headers.authorization===`Bearer ${process.env.SERVICECRM_ADMIN_TOKEN}`;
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

createServer(async(req,res)=>{try{
  const url=new URL(req.url,`http://${req.headers.host}`);
  if(req.method==='POST'&&url.pathname==='/api/payments/razorpay/order')return await createOrder(req,res);
  if(req.method==='POST'&&url.pathname==='/api/payments/razorpay/webhook')return await webhook(req,res);
  if(req.method==='GET'&&url.pathname==='/api/payments/razorpay/status')return json(res,200,{configured:configured(),currency:'INR',provider:'Razorpay'});
  if(req.method!=='GET')return json(res,405,{error:'Method not allowed.'});
  const requestPath=url.pathname==='/'?'index.html':url.pathname.slice(1);
  const file=normalize(join(root,requestPath));
  if(!file.startsWith(root)||!existsSync(file))return json(res,404,{error:'Not found.'});
  res.writeHead(200,{'Content-Type':type[extname(file)]||'application/octet-stream'});createReadStream(file).pipe(res);
}catch(error){json(res,error.status||500,{error:error.message||'Server error'})}}).listen(port,()=>console.log(`ServiceCRM: http://localhost:${port}`));
