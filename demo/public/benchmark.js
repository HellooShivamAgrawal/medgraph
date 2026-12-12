export async function renderBenchmark(container) {
  const url=new URL(location.href);
  // Keep bookmarks useful after retiring the two standalone comparison tables.
  const previous=url.searchParams.get("study");
  if(previous==="grounding" || previous==="interview"){
    if(previous==="grounding")url.searchParams.set("study","storage");
    else url.searchParams.delete("study");
    history.replaceState(history.state,"",url);
  }
  // A case bookmark opens the saved trial. The old landing page now
  // starts with an example visitors can check against the active graph.
  if(previous==="tools" && !url.searchParams.get("case")){
    url.searchParams.set("study","paths");
    url.searchParams.set("pair","4");
    url.searchParams.set("origin","clinical");
    url.searchParams.delete("backend");
    url.searchParams.delete("model");
    history.replaceState(history.state,"",url);
  }
  const requested=url.searchParams.get("study");
  const tabs = [
    ["cases","Follow-up questions","M5 3h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2 M7 8h10M7 12h6"],
    ["packs","Compare packs","M5 11l6-6a5.65 5.65 0 0 1 8 8l-6 6a5.65 5.65 0 0 1-8-8Zm3-3 8 8"],
    ["paths","Linked records","M10 14a4.5 4.5 0 0 0 6.5 0l3.5-3.5a4.6 4.6 0 0 0-6.5-6.5L11 6.5 M14 10a4.5 4.5 0 0 0-6.5 0L4 13.5A4.6 4.6 0 0 0 10.5 20l2.5-2.5"],
    ["storage","Why one .rl file?","M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h4"]
  ];
  const study=requested==="tools"?"paths":tabs.some(([key])=>key===requested)?requested:url.searchParams.has("pair")?"paths":"cases";
  const href=id=>"/?view=benchmark"+(id==="cases"?"":"&study="+id);
  container.innerHTML=`<nav class="studies" aria-label="Experiments">
    ${tabs.map(([id,label,path])=>`<a href="${href(id)}" ${id===study?'aria-current="page"':""}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>${label}</a>`).join("")}
    <label>Benchmark <select aria-label="Choose a benchmark">${tabs.map(([id,label])=>`<option value="${id}" ${id===study?"selected":""}>${label}</option>`).join("")}</select></label>
    </nav>`;
  container.querySelector(".studies select").onchange=e=>location.assign(href(e.target.value));
  const view = document.createElement("div");
  view.className = "benchmark";
  view.innerHTML = '<p role="status">Loading the recorded benchmark…</p>';
  container.append(view);
  try {
    if(study==="cases") return await (await import("./diagnostic.js")).diagnostic(view);
    if(study==="packs") return await (await import("./pack-check.js")).packCheck(view);
    if(requested==="tools") return await (await import("./tools-study.js")).renderTools(view);
    if(study==="storage") return await (await import("./storage.js")).storageView(view);
    const response = await fetch("/api/path-study");
    if (!response.ok) throw new Error("Benchmark unavailable");
    const data = await response.json();
    view.replaceChildren();
    await (await import("./path-study.js")).pathStudy(view,data);
  } catch (error) {
    console.error(error);
    view.innerHTML = `<p role="alert">Couldn’t load the benchmark results.</p><button type="button">Try again</button>`;
    view.querySelector("button").addEventListener("click", () => renderBenchmark(container));
  }
}
