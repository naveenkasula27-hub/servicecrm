import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,scryptSync,timingSafeEqual} from 'node:crypto';

const folder=join(process.cwd(),'data');
const file=join(folder,'servicecrm.json');
const empty=()=>({users:[],workspaces:[],records:{},sessions:[],invitations:[],portals:[]});
export async function readStore(){try{return JSON.parse(await readFile(file,'utf8'))}catch{return empty()}}
export async function writeStore(data){await mkdir(folder,{recursive:true});const temp=file+'.tmp';await writeFile(temp,JSON.stringify(data,null,2),'utf8');await rename(temp,file)}
export function passwordHash(password,salt=randomUUID().replaceAll('-','')){return `${salt}:${scryptSync(password,salt,64).toString('hex')}`}
export function passwordValid(password,stored){try{const [salt,hash]=stored.split(':');const actual=Buffer.from(scryptSync(password,salt,64).toString('hex'),'hex');const expected=Buffer.from(hash,'hex');return actual.length===expected.length&&timingSafeEqual(actual,expected)}catch{return false}}
export function validEmail(value){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value||'').trim().toLowerCase())}
export function newWorkspace({name,email,password}){if(!name||name.length>120)throw Object.assign(Error('Enter a workspace name.'),{status:400});if(!validEmail(email))throw Object.assign(Error('Enter a valid email.'),{status:400});if(typeof password!=='string'||password.length<12)throw Object.assign(Error('Use a password with at least 12 characters.'),{status:400});const workspaceId=randomUUID(),userId=randomUUID(),now=new Date().toISOString();return {workspaceId,user:{id:userId,email:email.trim().toLowerCase(),passwordHash:passwordHash(password),workspaceId,role:'owner',createdAt:now},workspace:{id:workspaceId,name:name.trim(),ownerEmail:email.trim().toLowerCase(),plan:'trial',trialEndsAt:new Date(Date.now()+14*86400000).toISOString(),createdAt:now},records:{workspace:{name:name.trim(),owner:email.trim().toLowerCase(),plan:'Trial',branding:'Default',usage:{leads:0,demos:0,users:1,storage:0}},team:[{name:email.trim().toLowerCase(),email:email.trim().toLowerCase(),role:'Owner',status:'Active'}],leads:[],bookings:[],payments:[],projects:[],audits:[{text:'Workspace created',at:'Just now'}],modules:{booking:true,payments:true}}}}
