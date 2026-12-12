// A typo can offer a choice but must never select a disease or a medicine.
export function oneEdit(a,b) {
  if (a===b || Math.abs(a.length-b.length)>1) return false;
  if (a.length>b.length) return oneEdit(b,a);
  let i=0;
  while (i<a.length && a[i]===b[i]) i++;
  if (a.length<b.length) return a.slice(i)===b.slice(i+1);
  return a.slice(i+1)===b.slice(i+1) || (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2));
}

const names = `MATCH (n)
WHERE n:Disease OR n:Phenotype OR n:RxNormIngredient OR n:PrimeDrug
RETURN collect({id:n.id, name:n.name}) AS entries`;
const dictionaries = new WeakMap();
export async function spelling(q,run) {
  if (q.length<5 || q.length>45 || !/^[a-z -]+$/i.test(q)) return [];
  if (!dictionaries.has(run)) {
    const pending = run(names).then(r=>r.rows[0].entries)
      .catch(e=>{dictionaries.delete(run); throw e;});
    dictionaries.set(run,pending);
  }
  const words = await dictionaries.get(run);
  const text = q.toLowerCase();
  const results=[];
  for(const word of words) {
    if(!word.name || !oneEdit(text,word.name.toLowerCase())) continue;
    const system = word.id.split(":")[0];
    results.push({...word, system, type:system==="HP"?"finding":system==="MONDO"?"disease":"medicine"});
  }
  return results.sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id)).slice(0,8);
}
