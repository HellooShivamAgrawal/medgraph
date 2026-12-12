import { copyFileSync, chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function start() {
  const dir = mkdtempSync("/tmp/medgraph-");
  // Use the matching runtime loader even on hosts with an older system glibc.
  for (const file of ["ld-linux-x86-64.so.2","libc.so.6","libm.so.6","relate"]) {
    copyFileSync(resolve("runtime",file), dir+"/"+file);
    chmodSync(dir+"/"+file, 0o700);
  }
  process.env.RELATE_BIN = dir+"/start";
  writeFileSync(process.env.RELATE_BIN, `#!/bin/sh
exec ${dir}/ld-linux-x86-64.so.2 --library-path ${dir} ${dir}/relate "$@"
`, {mode:0o700});
  process.env.MEDGRAPH_HOSTED = "1";
  const server = await import(pathToFileURL(resolve("demo/server.mjs")).href);
  await server.ready;
}

let ready;
export default async function graph(request) {
  const {pathname,search} = new URL(request.url);
  if (!/^\/(api|cases)\//.test(pathname)) return new Response(null,{status:404});
  if (request.method === "POST" && pathname.startsWith("/api/case") &&
      request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({error:"Open MedGraph directly."}, {status:403});
  }
  await (ready ??= start());
  const headers = new Headers();
  for (const name of ["content-type","sec-fetch-site"]) {
    if (request.headers.has(name)) headers.set(name,request.headers.get(name));
  }
  return fetch("http://127.0.0.1:4178"+pathname+search, {
    method:request.method, headers, body:request.body, duplex:"half",
  });
}
export const config = { path:["/api/*","/cases/*"] };
