import { mk, manifests } from "./rt.ts";
const enc = await mk();
const txt = `{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"final","code":{"text":"x"},"valueQuantity":{"value":5.50,"unit":"mg"}}},{"fullUrl":"resource:2","resource":{"resourceType":"Observation","status":"final","code":{"text":"y"},"valueQuantity":{"value":12345678901234567890123,"unit":"mg"}}},{"fullUrl":"resource:3","resource":{"resourceType":"Observation","status":"final","code":{"text":"z"},"valueQuantity":{"value":1e2,"unit":"mg"}}}]}`;
const { bytes } = enc.encodeCard(txt, { manifestHash: manifests["ips"] });
console.log(enc.decodeCard(bytes).text);
