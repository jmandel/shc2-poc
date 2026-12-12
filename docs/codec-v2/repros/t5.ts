import { mk } from "./rt.ts";
const enc = await mk();
const b = {resourceType:"Bundle",type:"collection",entry:[
 {fullUrl:"https://ehr.example.org/fhir/Patient/p1",resource:{resourceType:"Patient",id:"p1"}},
 {fullUrl:"urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",resource:{resourceType:"Observation",id:"o1",status:"final",code:{text:"x"},subject:{reference:"Patient/p1/_history/3"},hasMember:[{reference:"Observation/o1"}]}}]};
console.log(JSON.stringify(enc.prepareBundle(b).doc));
