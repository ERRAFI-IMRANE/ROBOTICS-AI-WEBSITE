import { useEffect, useState } from "react";
import { PublicFormLayout } from "./DynamicFormPage/DynamicFormPage";
import { supabase } from "../lib/supabaseClient";
import "./Certificates.css";

async function call(action, payload={}, admin=false) {
  const headers={"Content-Type":"application/json"};
  if(admin) headers.Authorization="Bearer "+(await supabase.auth.getSession()).data.session?.access_token;
  const response=await fetch("/api/certificates",{method:"POST",headers,body:JSON.stringify({action,...payload})});
  if(response.ok && ["image/png","application/pdf"].includes(response.headers.get("content-type")?.split(";")[0])) return response.blob();
  const data=await response.json();
  if(!response.ok) throw new Error(data.error || "Please try again.");
  return data;
}

function Export({blob}) {
  const [url,setUrl]=useState("");
  useEffect(()=>{
    const src=URL.createObjectURL(blob);
    setUrl(src);
    return ()=>URL.revokeObjectURL(src);
  },[blob]);
  function print(){
    const win=window.open("","_blank");
    if(!win) return window.alert("Allow pop-ups to print the certificate.");
    win.opener=null;
    win.document.title="RAITHON";
    const style=win.document.createElement("style");
    style.textContent="@page{size:20in 11.25in;margin:0}body{margin:0}img{display:block;width:100%}";
    win.document.head.append(style);
    const img=win.document.createElement("img");
    img.onload=()=>win.print();
    img.src=url;
    win.document.body.append(img);
  }
  return url && <div className="cert-export"><img src={url} alt="Your RAITHON participation certificate"/>
    <a download="RAITHON.png" href={url}>Download PNG</a><button onClick={print}>Print / Save PDF</button></div>;
}

export function CertificatePage({onBack,...props}) {
  const [enabled,setEnabled]=useState(null);
  const [download,setDownload]=useState("");
  useEffect(()=>()=>{if(download) URL.revokeObjectURL(download);},[download]);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  useEffect(()=>{call("status").then(data=>setEnabled(data.enabled)).catch(()=>setMessage("Could not load certificates. Refresh to retry."));},[]);
  async function submit(event){
    event.preventDefault();
    if(busy)return;
    setBusy(true);
    setMessage("");
    try {
      const name=new FormData(event.currentTarget).get("name");
      const blob=await call("download",{name});
      const url=URL.createObjectURL(blob);
      setDownload(url);
      const link=document.createElement("a");
      link.href=url;
      link.download="RAITHON.pdf";
      document.body.append(link);
      link.click();
      link.remove();
    }catch(e){setMessage(e.message);}
    finally{setBusy(false);}
  }
  return <PublicFormLayout {...props} animateIn handleClose={onBack}>
    <section className="reg-application dynamic-form-shell">
      <div className="reg-intro"><p className="reg-eyebrow">EST SAFI / ROBOTICS &amp; AI CLUB</p>
        <h1>RAITHON certificate</h1><p className="reg-intro-copy">Enter your name as it appears on the attendance list to download your PDF.</p></div>
      {enabled===false && <p className="reg-notice">Certificate downloads are paused.</p>}
      {enabled===null && !message && <p>Checking availability…</p>}
      {enabled && <form className="reg-form dynamic-public-form" onSubmit={submit}>
        <div className="reg-field dynamic-public-field"><label htmlFor="cert-name">Full name</label><input id="cert-name" name="name" autoComplete="name" required maxLength={120} placeholder="First and last name" disabled={busy} onChange={()=>{setDownload("");setMessage("");}}/></div>
        <button className="reg-submit" disabled={busy}>{busy?"Preparing PDF…":"Get certificate"} <span>↗</span></button>
      </form>}
      {download && <p className="reg-notice" role="status">Your PDF is ready. <a href={download} download="RAITHON.pdf">Download again</a></p>}
      {message && <p className="reg-notice" role="status">{message}</p>}
    </section>
  </PublicFormLayout>;
}

export function AdminCertificates(){
  const [data,setData]=useState(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [preview,setPreview]=useState(null);
  const [query,setQuery]=useState("");
  const [logs,setLogs]=useState(false);
  async function run(action,payload={}){
    if(busy)return;
    setBusy(true);
    setMessage("");
    try{
      const result=await call(action,payload,true);
      if(action==="preview"){setPreview(result);return;}
      setData(action==="list"?result:await call("list",{},true));
      if(action!=="list") setMessage("Changes saved.");
    }catch(e){setMessage(e.message);}
    finally{setBusy(false);}
  }
  useEffect(()=>{
    let active=true;
    setBusy(true);
    call("list",{},true).then(result=>{if(active)setData(result);})
      .catch(e=>{if(active)setMessage(e.message);})
      .finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[]);
  const link=location.origin+"/certifs/raithon";
  return <div className="admin-tab-content cert-admin">
    <div className="admin-view-header"><div><h1 className="admin-page-title">Certificates</h1><p className="admin-page-desc">RAITHON · Participation</p></div>
      <button className="btn-secondary" disabled={busy} onClick={()=>run("list")}>Refresh</button></div>
    {message && <p role="status" className="reg-notice">{message}</p>}
    {busy && <p role="status">Working…</p>}
    {data && <fieldset disabled={busy}>
      <div className="cert-row"><a href={link} target="_blank" rel="noreferrer">{link}</a>
        <strong>{data.enabled?"Live":"Paused"}</strong><button className="btn-primary" onClick={()=>run("toggle",{enabled:!data.enabled})}>{data.enabled?"Pause link":"Activate link"}</button></div>
      <div className="cert-row"><button className="btn-secondary" aria-pressed={!logs} onClick={()=>setLogs(false)}>Eligible ({data.people.length})</button>
        <button className="btn-secondary" aria-pressed={logs} onClick={()=>setLogs(true)}>Download history</button>
        <input type="search" aria-label="Search recipients" placeholder="Search names…" value={query} onChange={e=>setQuery(e.target.value)}/></div>
      {logs ? <><p>Latest 1,000 certificate requests served</p>
        {data.history.filter(p=>p.name.toLowerCase().includes(query.toLowerCase())).map((p,i)=><div className="cert-row" key={i}><strong>{p.name}</strong><time>{new Date(p.downloaded_at).toLocaleString()}</time></div>)}
        {!data.history.length && <p>No downloads yet.</p>}</> : <>
        <form className="cert-row" onSubmit={e=>{e.preventDefault();run("add",{name:e.target.elements.person.value});}}>
          <input required name="person" aria-label="New participant" placeholder="Full name" maxLength={100}/><button className="btn-primary">+ Add participant</button></form>
        <p>Anyone with a matching name can download a PDF while the link is live.</p>
        {data.people.filter(p=>p.name.toLowerCase().includes(query.toLowerCase())).map(p=>
          <div className="cert-row" key={p.id}>
            <strong>{p.name}</strong>
            <button type="button" className="btn-secondary" onClick={()=>run("preview",{id:p.id})}>Preview</button>
            <button type="button" className="btn-secondary btn-danger" onClick={()=>{if(window.confirm("Revoke access for "+p.name+"?"))run("remove",{id:p.id});}}>Remove</button>
          </div>)}
      </>}
    </fieldset>}
    {preview && <dialog className="cert-preview" ref={el=>{if(el&&!el.open)el.showModal();}} onClose={()=>setPreview(null)}><form method="dialog"><button className="btn-secondary">Close</button></form><Export blob={preview}/></dialog>}
  </div>;
}
