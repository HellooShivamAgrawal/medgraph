import {esc} from "./ui.js";

// Only substitute tokens outside quoted literals and comments. The public server
// always executes its own parameterized statements, never this clipboard text.
const tokens = /\/\/[^\n]*|'(?:\\.|''|[^'\\])*'|"(?:\\.|""|[^"\\])*"|`(?:``|[^`])*`|\$[A-Za-z_]\w*|:[A-Za-z_]\w*|\b(?:UNWIND|MATCH|RETURN|WITH|ORDER|BY|WHERE|OPTIONAL|AS|AND|OR|NOT|IS|IN|NULL|STARTS|ENDS|CONTAINS|DISTINCT|ASC|DESC|CASE|WHEN|THEN|ELSE|END|LIMIT|SKIP|TRUE|FALSE|UNION|ALL|YIELD|CALL|EXISTS)\b|\b[A-Za-z_]\w*(?=\()|\b\d+(?:\.\d+)?\b|<-|->/gi;

function literal(v) {
  if (Array.isArray(v)) return "["+v.map(literal).join(", ")+"]";
  if (v && typeof v==="object") return "{"+Object.entries(v).map(([k,x])=>k+": "+literal(x)).join(", ")+"}";
  if (typeof v==="string") return "'"+v.replaceAll("\\","\\\\").replaceAll("'","\\'").replaceAll("\n","\\n").replaceAll("\r","\\r")+"'";
  return String(v);
}

export function statement(cypher,params={}) {
  return cypher.replace(tokens,token=>token.startsWith("$") && Object.hasOwn(params,token.slice(1))
    ? literal(params[token.slice(1)]) : token);
}

function highlight(line,params) {
  let html="", pos=0;
  for (const {index,0:token} of line.matchAll(tokens)) {
    const first=token[0];
    let cls="kw", tip="";
    if(first==="/") cls="comment";
    else if(first==="$") {
      cls="param";
      if(Object.hasOwn(params,token.slice(1))) tip=` title="${esc(literal(params[token.slice(1)]))}"`;
    } else if(first===":") cls=token===token.toUpperCase()?"edge":"node";
    else if("'\"".includes(first) || first.charCodeAt(0)===96) cls="val";
    else if(/^[0-9]/.test(token)) cls="num";
    else if(first==="-"||first==="<") cls="edge";
    else if(line[index+token.length]==="(" && token!==token.toUpperCase()) cls="fun";
    html+=esc(line.slice(pos,index))+`<span class="cy-${cls}"${tip}>${esc(token)}</span>`;
    pos=index+token.length;
  }
  return html+esc(line.slice(pos));
}

export function codeBlock(cypher,params={},showValues=true) {
  const values=Object.entries(params);
  const lines=cypher.trim().split("\n");
  if(showValues && values.length) lines.push("",...values.map(([k,v])=>"// $"+k+" = "+literal(v)));
  return `<pre class="rq-code" tabindex="0" aria-label="Cypher statement">${lines.map((line,i)=>`<span class="cy-line" data-line="${i+1}">${highlight(line,params)}</span>`).join("\n")}</pre>`;
}
export async function copyQuery(cypher,params={}) {
  const text=statement(cypher,params);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const old=document.activeElement;
    const box=document.createElement("textarea");
    box.className="rq-clip";box.readOnly=true;box.value=text;
    document.body.append(box);
    try {
      box.focus({preventScroll:true});box.select();
      if(!document.execCommand("copy")) throw Error("Copy unavailable");
    } finally {box.remove();old?.focus({preventScroll:true});}
  }
}
