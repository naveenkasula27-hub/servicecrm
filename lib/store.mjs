import {MongoClient} from 'mongodb';
import {readStore as readLocalStore,writeStore as writeLocalStore} from './local-store.mjs';

const uri=process.env.MONGODB_URI;
const mode=uri?'mongodb':'local';
let database;
let initializing;

const empty=()=>({users:[],workspaces:[],records:{},sessions:[],invitations:[],portals:[]});

export function initializeStore(){
  if(!initializing)initializing=(async()=>{
    if(mode==='local')return {mode};
    const client=new MongoClient(uri,{serverSelectionTimeoutMS:8000,maxPoolSize:5});
    await client.connect();
    database=client.db();
    await database.collection('servicecrm_state').createIndex({_id:1});
    const collection=database.collection('servicecrm_state');
    const existing=await collection.findOne({_id:'primary'});
    if(!existing){
      const local=await readLocalStore();
      if(local.users.length)await collection.insertOne({_id:'primary',data:local,updatedAt:new Date(),migratedFrom:'local-json'});
    }
    return {mode};
  })().catch(error=>{initializing=undefined;throw error});
  return initializing;
}

export async function readStore(){
  if(mode==='local')return readLocalStore();
  const saved=await database.collection('servicecrm_state').findOne({_id:'primary'});
  return saved?.data||empty();
}

export async function writeStore(data){
  if(mode==='local')return writeLocalStore(data);
  await database.collection('servicecrm_state').replaceOne(
    {_id:'primary'},
    {_id:'primary',data,updatedAt:new Date()},
    {upsert:true}
  );
}

export function storageMode(){return mode}
