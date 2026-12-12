import {esc, number, source} from "./ui.js";

const countLabel = n => number(n)+(n===1?" report":" reports");
const title = s => s.charAt(0).toUpperCase()+s.slice(1);
// Relative anchors keep adjacent labels apart. The same datum and count
// control both renderings. Never draw a relationship between two reactions.
const wide=[[18,17],[50,13],[82,17],[13,48],[87,48],[21,78],[50,77],[79,78]];
const narrow=[[24,14],[76,14],[17,49],[83,49],[26,78],[74,78]];
const order={1:[1],2:[3,4],3:[1,5,7],4:[0,2,5,7],5:[1,3,4,5,7],6:[0,2,3,4,5,7],7:[0,1,2,3,4,5,7]};
const mobileOrder={1:[0],2:[0,5],3:[0,1,4],4:[0,1,4,5],5:[0,1,2,3,4]};
const anchors=(small,n)=>{
  if(n===1) return [[50,16]];
  const points=small?narrow:wide;
  return (small?mobileOrder:order)[n]?.map(i=>points[i])||points;
};
const wholeTerm=(item,section)=>{
  const term=item.name.toLowerCase(),text=section.detail.toLowerCase();
  for(let start=text.indexOf(term);start>=0; start=text.indexOf(term,start+1)){
    if(!/[\p{L}\p{N}]/u.test((text[start-1]||"")+(text[start+term.length]||""))) return true;
  }
  return false;
};
const safetyFields=["adverse_reactions","warnings_and_cautions","warnings","boxed_warning"];
function labelCheck(row,label){
  if(!label)return "";
  const sections=label.items.filter(i=>safetyFields.includes(i.field) && i.detail);
  if(!sections.length)return "";
  const found=sections.find(i=>wholeTerm(row,i));
  const brand=label.label?.brand;
  return `<div class="rp-check">${found ? `<button type="button" data-section="label" data-field="${esc(found.field)}" data-word="${esc(row.name)}">Same wording in ${esc(brand)} · ${esc(found.name)} →</button>` :
    `No exact wording in the available reaction or warning sections for ${esc(brand)}. Synonyms may differ.`}</div>`;
}

export function reportView(main, group, subject, label, route) {
  const forward=subject.type==="medicine";
  const items=[...group.items].sort((a,b)=>b.count-a.count);
  const heading=forward?"Reported reactions":"Medicines in FDA reports";
  const unit=forward?"terms":"medicines";
  const stamp=items[0].source;
  main.innerHTML=`<section class="rp" aria-label="${heading}">
    <header><div><h2>${heading}</h2><span>${number(items.length)} ${unit} · ${esc(stamp)}</span></div>
      <div class="rp-modes" role="group" aria-label="View reports">
        <button data-mode="graph" aria-pressed="true"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="m5 9 7-5m-7 5 7 5"/><circle cx="4" cy="9" r="3"/><circle cx="13" cy="4" r="2.5"/><circle cx="13" cy="14" r="2.5"/></svg>Graph</button>
        <button data-mode="list" aria-pressed="false"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M2 4h14M2 9h14M2 14h14"/></svg>List</button>
      </div></header>
    <p class="rp-scope">${esc(group.description)}</p>
    <div class="rp-tools"><input type="search" placeholder="Search ${forward?"reported terms":"medicines"}…" aria-label="Filter these connections">
      <span data-window role="status"></span>
      <button aria-label="Previous report group" data-page="-1">←</button>
      <button aria-label="Next report group" data-page="1">→</button></div>
    <div data-stage></div>
    <div class="rp-legend"></div>
    <div class="rp-selection" aria-live="polite"></div>
    </section>`;
  const root=main.querySelector(".rp"), get=s=>root.querySelector(s);
  const input=get("input"), stage=get("[data-stage]"), selection=get(".rp-selection");
  let rows=items,offset=0,compact=root.clientWidth<490,mode="graph";
  const pageSize=()=>mode==="list"?10:compact?6:8;
  const params=new URL(location.href).searchParams;
  let selected=items.find(i=>i.target.id===params.get("report"))||items[0];
  function keepCurrent(){
    const i=rows.indexOf(selected);
    offset=i<0?0:i-i%pageSize();
  }
  function pick(item,update){
    selected=item;
    for(const node of stage.querySelectorAll("[data-report-index]")) {
      const active=rows[Number(node.dataset.reportIndex)]===selected;
      node.setAttribute("aria-pressed",String(active));
      stage.querySelector(`[data-path="${node.dataset.reportIndex}"]`)?.classList.toggle("rp-active",active);
    }
    if(update){
      const url=new URL(location.href);
      if(item)url.searchParams.set("report",item.target.id);else url.searchParams.delete("report");
      history.replaceState(history.state,"",url);
    }
    selection.hidden=!item;
    if(!item){selection.replaceChildren();return;}
    selection.innerHTML=`<div class="rp-picked"><div><strong>${esc(title(item.name))}</strong>
      <span>${countLabel(item.count)} · ${esc(item.detail)}</span></div>
      <a href="${esc(route(item.target.id))}&amp;section=reactions">${forward?"See medicines":"See reported terms"} →</a></div>
      ${forward?labelCheck(item,label):""}
      <details><summary>Source &amp; record</summary>${source(item.url,item.source)}<p>${esc(item.locator)}</p>
      <small>One report can include several terms. The counts can overlap.</small></details>`;
  }
  function draw(update=false) {
    const part=rows.slice(offset,offset+pageSize()),n=part.length;
    get("[data-window]").textContent=n?`${number(offset+1)}–${number(offset+n)} of ${number(rows.length)}`:"0 matches";
    get('[data-page="-1"]').disabled=offset===0;
    get('[data-page="1"]').disabled=offset+n>=rows.length;
    for(const b of root.querySelectorAll("[data-mode]"))b.setAttribute("aria-pressed",String(b.dataset.mode===mode));
    const legend=get(".rp-legend");
    legend.textContent=!n?"":mode==="graph"?"Bubble area shows report count within this group. Select a bubble to follow its link.":"Ordered by report count. Select a row to inspect it.";
    stage.className=!n?"rp-empty":mode==="graph"?"rp-network":"rp-list";
    if(!n){
      stage.innerHTML='<span>No matching terms in this release.</span><button data-clear>Clear filter</button>';
    }else if(mode==="list"){
      stage.innerHTML=part.map((row,i)=>`<button data-report-index="${i+offset}"><span>${esc(title(row.name))}</span>
        <b>${number(row.count)}</b><i></i></button>`).join("");
      stage.querySelectorAll("i").forEach((bar,i)=>bar.style.width=100*part[i].count/rows[0].count+"%");
    }else{
      const points=anchors(compact,n),cy=compact?39:47;
      const max=compact?Math.min(70,root.clientWidth*.24):Math.min(90,root.clientWidth*.16);
      stage.innerHTML=`<svg class="rp-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        ${points.map(([x,y],i)=>`<path data-path="${offset+i}" d="M50 ${cy} Q ${50+(x-50)*.64} ${cy+(y-cy)*.31},${x} ${y}"/>`).join("")}</svg>
        <span class="rp-hub" title="${esc(subject.name)}">${esc(title(subject.name))}</span>
        ${part.map((row,i)=>{
          const size=max*Math.sqrt(row.count/part[0].count);
          const tiny=size<22 || size<10+String(number(row.count)).length*6;
          return `<button data-report-index="${i+offset}" class="rp-node" aria-label="${esc(title(row.name))}, ${countLabel(row.count)}" title="${esc(title(row.name))} · ${countLabel(row.count)}">
            <b>${tiny?"":number(row.count)}</b><span>${esc(title(row.name))}${tiny?" · "+number(row.count):""}</span></button>`;
        }).join("")}`;
      get(".rp-hub").style.top=cy+"%";
      stage.querySelectorAll(".rp-node").forEach((node,i)=>{
        const [x,y]=points[i];
        const size=max*Math.sqrt(part[i].count/part[0].count);
        node.style.left=x+"%";node.style.top=y+"%";
        node.style.setProperty("--d",size.toFixed(2)+"px");
        node.style.setProperty("--font",Math.min(19,Math.max(11,size/3.6))+"px");
      });
    }
    pick(part.includes(selected)?selected:part[0],update);
  }
  input.oninput=()=>{
    const term=input.value.trim().toLowerCase();
    rows=term?items.filter(i=>i.name.toLowerCase().includes(term)):items;
    offset=0;selected=rows[0];draw(true);
  };
  root.onclick=e=>{
    const b=e.target.closest("button");
    if(!b)return;
    if(b.dataset.mode){mode=b.dataset.mode;keepCurrent();draw();}
    if(b.dataset.page){offset+=pageSize()*Number(b.dataset.page);draw(true);}
    if(b.dataset.reportIndex!==undefined)pick(rows[Number(b.dataset.reportIndex)],true);
    if(b.hasAttribute("data-clear")){input.value="";input.oninput();input.focus();}
  };
  keepCurrent();draw();
  // Reflow on a panel width change, also when the detached record is mounted.
  let width=root.clientWidth;
  const observer=new ResizeObserver(()=>{
    if(!root.isConnected){observer.disconnect();return;}
    if(width===root.clientWidth)return;
    width=root.clientWidth;compact=width<490;keepCurrent();draw();
  });
  observer.observe(root);
}
