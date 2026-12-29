import sharp from "sharp";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import { requireClubPermission } from "./adminAuth.js";
import { json, readJsonBody } from "./attendance.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const words = name => name.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().match(/[a-z]+/g) || [];
export function matches(name, people) {
  const query = words(name);
  if (!query.length) return [];
  const exact = people.filter(p => words(p.name).sort().join(" ") === [...query].sort().join(" "));
  if (exact.length) return exact;
  return people.filter(p => {
    const tokens = words(p.name);
    return tokens.join("") === query.join("") || query.every(w => {
      const i = tokens.indexOf(w);
      if (i < 0) return false;
      tokens.splice(i,1);
      return true;
    });
  });
}

export async function renderCertificate(name, background, glyph) {
  name = name.trim().replace(/\s+/g," ").normalize("NFC").replace(/[’‘]/g,"'").replace(/[‑–]/g,"-");
  if (!name || ![...name].every(c => glyph[c]) || !/\p{L}/u.test(name)) throw new Error("Unsupported lettering");
  let cursor=0,min=Infinity,max=-Infinity,up=0,down=0,paths="";
  for (const c of name) {
    const [path,advance,box]=glyph[c];
    if (box) {
      min=Math.min(min,cursor+box[0]); max=Math.max(max,cursor+box[2]);
      up=Math.max(up,box[3]); down=Math.max(down,-box[1]);
    }
    if(path) paths+='<path transform="translate('+cursor+' 0)" d="'+path+'"/>';
    cursor+=advance;
  }
  const em=110*4/3/2048, width=(max-min)*em;
  up*=em; down*=em;
  let k=Math.min(1,938/Math.max(width,1),275/Math.max(1,up+down));
  let x=600-width*k/2-min*em*k;
  let baseline=Math.min(686-down*k,Math.max(411+up*k,Math.min(623.5,553+(up-down)*k/2)));
  if(name==="Imrane Errafi"){x=108;baseline=623.5;k=1;}
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><g fill="#091c54" transform="translate('+x+' '+baseline+') scale('+em*k+' '+(-em*k)+')">'+paths+'</g></svg>';
  return sharp(background).composite([{input:Buffer.from(svg)}]).png().toBuffer();
}

async function checked(request) {
  const {data,error}=await request;
  if(error) throw error;
  return data;
}
async function file(bucket,key,digest) {
  const bytes=Buffer.from(await (await checked(bucket.download(key))).arrayBuffer());
  if(digest && hash(bytes)!==digest) throw new Error("Unexpected kit asset");
  return bytes;
}
export default async function certificates(req,res) {
  if(req.method!=="POST") return json(res,405,{error:"POST required."});
  try {
    const {action,id,name,enabled}=await readJsonBody(req);
    const admin=!["status","download"].includes(action);
    if(admin) await requireClubPermission(req,"certificates");
    const env=process.env;
    const db=createClient(env.SUPABASE_URL||env.VITE_SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,
      {auth:{persistSession:false,autoRefreshToken:false}});
    const bucket=db.storage.from("raithon-private");
    const people=()=>db.from("cert_people");
    const event=()=>db.from("cert_events");
    const ok=data=>json(res,200,data);
    const fail=(error,status=400)=>json(res,status,{error});
    const image=bytes=>{
      res.setHeader("Cache-Control","private, no-store");
      res.setHeader("Content-Type","image/png");
      res.setHeader("X-Content-Type-Options","nosniff");
      return res.end(bytes);
    };
    const state=await checked(event().select("enabled").eq("slug","raithon").single());
    if(action==="status") return ok(state);
    if(!admin && !state.enabled) return fail("Certificate downloads are paused.",403);
    if(action==="list") return ok({...state,
      people:await checked(people().select("id,name").eq("active",true).order("name")),
      history:await checked(db.from("cert_history").select("name,downloaded_at").order("downloaded_at",{ascending:false}).limit(1000))});
    if(action==="toggle" && typeof enabled==="boolean") {
      await checked(event().update({enabled}).eq("slug","raithon"));
      return ok({});
    }
    if(action==="remove") {
      await checked(people().update({active:false}).eq("id",id).select("id").single());
      return ok({});
    }
    if(action==="add" && typeof name==="string" && name.length<=100 && /^[\p{L}][\p{L} .'-]*$/u.test(name.trim())) {
      const display=name.trim().replace(/\s+/g," ").normalize("NFC").toLowerCase().replace(/(^|[ '-])\p{L}/gu,s=>s.toUpperCase());
      const existing=await checked(people().select("id,active").ilike("name",display).maybeSingle());
      if(existing?.active) return fail("Already on the list.");
      await checked(existing?people().update({active:true}).eq("id",existing.id):people().insert({name:display}));
      return ok({});
    }
    if(action==="preview" || action==="download") {
      let person;
      if(action==="preview") {
        person=await checked(people().select("name").eq("id",id).eq("active",true).single());
      } else {
        if(typeof name!=="string" || name.length>120 || !name.trim()) return fail("Enter your name.");
        const found=matches(name,await checked(people().select("id,name").eq("active",true)));
        if(!found.length) return fail("Sorry, we couldn’t find your name on the RAITHON attendance list. Check the spelling or contact the club.");
        if(found.length>1) return fail("Several participants match. Please enter your full name.");
        person=found[0];
      }
      const bg=await file(bucket,"certificate.png","c8f680afa855d9fd1a7c59e795195b97a8ce00317c879f0e329ba6bb8d80b715");
      const glyph=await file(bucket,"lettering.json","84528617bd4d32b7720a5525f3a9db6e5455e698fd4109b52b351e25a2e68953");
      const bytes=await renderCertificate(person.name,bg,JSON.parse(glyph));
      if(action==="preview") return image(bytes);
      const pdf=await certificatePdf(bytes);
      const allowed=await checked(db.rpc("cert_record_download",{p_id:person.id,p_name:person.name}));
      if(!allowed) return fail("This certificate is no longer available.",403);
      res.setHeader("Cache-Control","private, no-store");
      res.setHeader("Content-Type","application/pdf");
      res.setHeader("Content-Disposition",'attachment; filename="RAITHON.pdf"');
      res.setHeader("X-Content-Type-Options","nosniff");
      return res.end(pdf);
    }
    return fail("Invalid request.");
  } catch(e) {
    const status=[401,403].includes(e.statusCode)?e.statusCode:500;
    return json(res,status,{error:status===500?"Certificate service unavailable. Check setup and lettering.":"Certificate admin access required."});
  }
}

export async function certificatePdf(bytes) {
  const pdf=await PDFDocument.create();
  const image=await pdf.embedPng(bytes);
  const width=image.width*0.75, height=image.height*0.75;
  pdf.addPage([width,height]).drawImage(image,{x:0,y:0,width,height});
  return Buffer.from(await pdf.save());
}
