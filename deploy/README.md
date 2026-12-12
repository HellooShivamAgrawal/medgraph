# MedGraph on Netlify

[Production](https://medgraph-relate.netlify.app/)

From the repository root on macOS, run the following to deploy your own copy with the signed-in Netlify CLI. Set `NETLIFY_SITE_ID` to your own site ID and `SITE_URL` to its HTTPS origin.

```sh
sh deploy/stage.sh
cd data/derived/netlify
netlify deploy --no-build --prod --site "${NETLIFY_SITE_ID:?Set your Netlify site ID}"
curl -fsS "$SITE_URL/api/replay"
```

The staging script replaces generated directories in data/derived/netlify. It checks the Linux binary and Debian runtime hashes, validates the teaching release and applies the release script’s report redactions. Only the public folder is served directly. The function starts a loopback Node server and a read-only Relate process per warm instance. The bundled graph needs no persistent volume. The hosted form accepts fictional notes. The research build stays local.

Set MEDGRAPH_CASE_AI_KEY as a masked production secret in Netlify. Only an explicit AI request sends graph-resolved finding names, their status, candidate names and an optional age band to OpenRouter. The server limits calls to 30 per hour per warm instance. A provider key budget is needed for a global spending cap. The raw note goes to the MedGraph server for review. Never enter patient data.

After publishing, open Case notes, select Dark urine and back pain, use reviewed details, skip abdominal pain and compare fever. Expect three records. Updates require a new deploy.
