import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {createReadStream,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname,join,normalize} from 'node:path';
import {newWorkspace,passwordHash,passwordValid,validEmail} from './lib/local-store.mjs';
import {initializeStore,readStore,storageMode,writeStore} from './lib/store.mjs';

const root=join(process.cwd(),'dist');
const port=Number(process.env.PORT||4173);
const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8'};
const required=['RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET','SERVICECRM_ADMIN_TOKEN'];
const configured=()=>required.every(key=>Boolean(process.env[key]));
const raw=(req,maxBytes=1_000_000)=>new Promise((resolve,reject)=>{const chunks=[];let size=0;req.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){reject(Object.assign(Error('Request too large'),{status:413}));req.destroy()}else chunks.push(chunk)});req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject)});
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
const teamRoles=new Set(['admin','sales','designer']);
async function invite(req,res){
  const current=await requireSession(req);
  if(!['owner','admin'].includes(current.role))return json(res,403,{error:'Only owners and admins can invite team members.'});
  const input=JSON.parse((await raw(req)).toString('utf8')||'{}'),email=String(input.email||'').trim().toLowerCase(),name=String(input.name||'').trim(),role=String(input.role||'').trim().toLowerCase();
  if(!name||name.length>120||!validEmail(email)||!teamRoles.has(role))return json(res,400,{error:'Enter a name, valid email, and permitted role.'});
  const store=await readStore();
  if(store.users.some(user=>user.email===email)|| (store.invitations||[]).some(row=>row.email===email&&new Date(row.expiresAt)>new Date()))return json(res,409,{error:'This email already has access or a pending invitation.'});
  const token=randomBytes(32).toString('base64url'),expiresAt=new Date(Date.now()+7*86400_000).toISOString();
  store.invitations=store.invitations||[];
  store.invitations.push({tokenHash:tokenHash(token),workspaceId:current.workspaceId,email,name,role,expiresAt,createdAt:new Date().toISOString()});
  const records=store.records[current.workspaceId];
  records.team=records.team||[];
  records.team.push({name,email,role:role[0].toUpperCase()+role.slice(1),status:'Invite sent'});
  records.audits=records.audits||[];
  records.audits.unshift({text:`Invitation created for ${email}`,at:'Just now'});
  await writeStore(store);
  const origin=`${req.headers['x-forwarded-proto']||'http'}://${req.headers['x-forwarded-host']||req.headers.host}`;
  return json(res,201,{member:records.team.at(-1),inviteUrl:`${origin}/?invite=${token}`,expiresAt});
}
async function invitationInfo(req,res,token){
  const store=await readStore(),invite=(store.invitations||[]).find(row=>row.tokenHash===tokenHash(token)&&new Date(row.expiresAt)>new Date());
  if(!invite)return json(res,404,{error:'This invitation is invalid or has expired.'});
  const workspace=store.workspaces.find(row=>row.id===invite.workspaceId);
  return json(res,200,{name:invite.name,email:invite.email,role:invite.role,workspace:workspace?.name||'ServiceCRM workspace'});
}
async function acceptInvitation(req,res,token){
  const input=JSON.parse((await raw(req)).toString('utf8')||'{}'),password=String(input.password||'');
  if(password.length<12)return json(res,400,{error:'Use a password with at least 12 characters.'});
  const store=await readStore(),index=(store.invitations||[]).findIndex(row=>row.tokenHash===tokenHash(token)&&new Date(row.expiresAt)>new Date());
  if(index<0)return json(res,404,{error:'This invitation is invalid or has expired.'});
  const invite=store.invitations[index];
  if(store.users.some(user=>user.email===invite.email))return json(res,409,{error:'This email already has workspace access.'});
  const user={id:randomUUID(),email:invite.email,passwordHash:passwordHash(password),workspaceId:invite.workspaceId,role:invite.role,createdAt:new Date().toISOString()};
  store.users.push(user);store.invitations.splice(index,1);
  const records=store.records[user.workspaceId];
  const member=(records.team||[]).find(row=>row.email===user.email);if(member)member.status='Active';
  records.audits=(records.audits||[]);records.audits.unshift({text:`${user.email} joined the workspace`,at:'Just now'});
  await writeStore(store);await setSession(res,user);
  return json(res,201,{email:user.email,role:user.role});
}
async function createPortal(req,res){
  const current=await requireSession(req),input=JSON.parse((await raw(req)).toString('utf8')||'{}'),projectName=String(input.projectName||'').trim(),store=await readStore(),records=store.records[current.workspaceId];
  const project=(records.projects||[]).find(row=>row.name===projectName);
  if(!project)return json(res,404,{error:'Choose a project in this workspace.'});
  const token=randomBytes(32).toString('base64url'),expiresAt=new Date(Date.now()+30*86400_000).toISOString();
  store.portals=store.portals||[];
  store.portals.push({tokenHash:tokenHash(token),workspaceId:current.workspaceId,projectName,expiresAt,status:'Awaiting client review',feedback:[],createdAt:new Date().toISOString()});
  records.audits=records.audits||[];records.audits.unshift({text:`Client portal created for ${projectName}`,at:'Just now'});
  await writeStore(store);
  const origin=`${req.headers['x-forwarded-proto']||'http'}://${req.headers['x-forwarded-host']||req.headers.host}`;
  return json(res,201,{portalUrl:`${origin}/?portal=${token}`,expiresAt});
}
async function portalInfo(req,res,token){
  const store=await readStore(),portal=(store.portals||[]).find(row=>row.tokenHash===tokenHash(token)&&new Date(row.expiresAt)>new Date());
  if(!portal)return json(res,404,{error:'This client portal is invalid or has expired.'});
  const records=store.records[portal.workspaceId],workspace=store.workspaces.find(row=>row.id===portal.workspaceId),project=(records.projects||[]).find(row=>row.name===portal.projectName);
  const files=(portal.files||[]).map(file=>({id:file.id,name:file.name,type:file.type,size:file.size,uploadedAt:file.uploadedAt}));
  return json(res,200,{workspace:workspace?.name||'ServiceCRM',project:{name:portal.projectName,phase:project?.phase||'In progress',progress:project?.progress||0},status:portal.status,feedback:portal.feedback||[],files});
}
async function portalAction(req,res,token){
  const input=JSON.parse((await raw(req)).toString('utf8')||'{}'),action=String(input.action||''),comment=String(input.comment||'').trim();
  if(!['approved','changes_requested','comment'].includes(action))return json(res,400,{error:'Choose an approval action.'});
  if(['changes_requested','comment'].includes(action)&&!comment)return json(res,400,{error:'Add a message before sending.'});
  const store=await readStore(),portal=(store.portals||[]).find(row=>row.tokenHash===tokenHash(token)&&new Date(row.expiresAt)>new Date());
  if(!portal)return json(res,404,{error:'This client portal is invalid or has expired.'});
  if(action==='approved')portal.status='Approved';if(action==='changes_requested')portal.status='Changes requested';portal.feedback=portal.feedback||[];portal.feedback.unshift({action:action==='comment'?'Comment':portal.status,comment,at:new Date().toISOString()});
  const auditText=action==='approved'?`Client approved ${portal.projectName}`:action==='comment'?`Client commented on ${portal.projectName}`:`Client requested changes for ${portal.projectName}`;
  const records=store.records[portal.workspaceId];records.audits=records.audits||[];records.audits.unshift({text:auditText,at:'Just now'});
  await writeStore(store);return json(res,200,{ok:true,status:portal.status});
}
async function portalUpload(req,res,token){
  const input=JSON.parse((await raw(req,3_000_000)).toString('utf8')||'{}'),name=String(input.name||'').trim().replace(/[<>:"/\\|?*\x00-\x1F]/g,'_').slice(0,120),type=String(input.type||'application/octet-stream'),data=String(input.data||'');
  if(!name||!data||!['application/pdf','image/jpeg','image/png','image/webp','text/plain'].includes(type))return json(res,400,{error:'Upload a PDF, JPG, PNG, WEBP, or text file.'});
  let bytes;try{bytes=Buffer.from(data,'base64')}catch{return json(res,400,{error:'Invalid file data.'})}
  if(!bytes.length||bytes.length>2_000_000)return json(res,413,{error:'Files must be 2 MB or smaller.'});
  const store=await readStore(),portal=(store.portals||[]).find(row=>row.tokenHash===tokenHash(token)&&new Date(row.expiresAt)>new Date());
  if(!portal)return json(res,404,{error:'This client portal is invalid or has expired.'});
  portal.files=portal.files||[];if(portal.files.length>=5)return json(res,400,{error:'This portal already has 5 files.'});
  const file={id:randomUUID(),name,type,size:bytes.length,data:bytes.toString('base64'),uploadedAt:new Date().toISOString()};portal.files.push(file);
  const records=store.records[portal.workspaceId];records.audits=records.audits||[];records.audits.unshift({text:`Client uploaded ${name} for ${portal.projectName}`,at:'Just now'});
  await writeStore(store);return json(res,201,{file:{id:file.id,name:file.name,type:file.type,size:file.size,uploadedAt:file.uploadedAt}});
}
async function portalFile(req,res,token,fileId){
  const store=await readStore(),portal=(store.portals||[]).find(row=>row.tokenHash===tokenHash(token)&&new Date(row.expiresAt)>new Date()),file=portal?.files?.find(row=>row.id===fileId);
  if(!file)return json(res,404,{error:'File not found.'});
  res.writeHead(200,{'Content-Type':file.type,'Content-Length':Buffer.byteLength(file.data,'base64'),'Content-Disposition':`attachment; filename="${file.name.replaceAll('"','')}`,'Cache-Control':'private, no-store'});res.end(Buffer.from(file.data,'base64'));
}

export async function handler(req,res){try{
  await initializeStore();
  const url=new URL(req.url,`http://${req.headers.host}`);
  const forwarded=url.searchParams.get('__servicecrm_path');
  const pathname=forwarded===null?url.pathname:`/${forwarded}`.replace(/^\/+/,'/');
  if(req.method==='POST'&&pathname==='/api/setup')return await setup(req,res);
  if(req.method==='POST'&&pathname==='/api/session')return await login(req,res);
  if(req.method==='POST'&&pathname==='/api/team/invitations')return await invite(req,res);
  if(req.method==='POST'&&pathname==='/api/portals')return await createPortal(req,res);
  if(req.method==='DELETE'&&pathname==='/api/session'){const token=cookies(req).servicecrm_session,store=await readStore();store.sessions=(store.sessions||[]).filter(row=>row.tokenHash!==tokenHash(token));await writeStore(store);res.setHeader('Set-Cookie','servicecrm_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');return json(res,200,{ok:true})}
  if((req.method==='GET'||req.method==='PUT')&&pathname==='/api/data')return await data(req,res);
  if(req.method==='GET'&&pathname==='/api/me'){const current=await session(req);return json(res,200,{authenticated:Boolean(current),user:current?{email:current.email,role:current.role}:null})}
  const inviteMatch=pathname.match(/^\/api\/invitations\/([A-Za-z0-9_-]+)$/);
  if(inviteMatch&&req.method==='GET')return await invitationInfo(req,res,inviteMatch[1]);
  if(inviteMatch&&req.method==='POST')return await acceptInvitation(req,res,inviteMatch[1]);
  const portalMatch=pathname.match(/^\/api\/portals\/([A-Za-z0-9_-]+)$/);
  if(portalMatch&&req.method==='GET')return await portalInfo(req,res,portalMatch[1]);
  const portalFileMatch=pathname.match(/^\/api\/portals\/([A-Za-z0-9_-]+)\/files\/([A-Za-z0-9-]+)$/);
  if(portalFileMatch&&req.method==='GET')return await portalFile(req,res,portalFileMatch[1],portalFileMatch[2]);
  if(portalMatch&&req.method==='POST'&&url.searchParams.get('upload')==='1')return await portalUpload(req,res,portalMatch[1]);
  if(portalMatch&&req.method==='POST')return await portalAction(req,res,portalMatch[1]);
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
