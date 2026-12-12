import { clinicalReader } from "../../../src/clinical.ts";
import bp from "../../../cards/bp-smbp.json";
import cgm from "../../../cards/cgm-agp.json";
import cycle from "../../../cards/cycle-log.json";
import dental from "../../../cards/dental-chart.json";
import ecg from "../../../cards/ecg-strip.json";
import eye from "../../../cards/eye-exam.json";
import growth from "../../../cards/growth-chart.json";
import insurance from "../../../cards/insurance-card.json";
import ips from "../../../cards/ips-full.json";

const inspect = clinicalReader([bp, cgm, cycle, dental, ecg, eye, growth, insurance, ips]);
self.onmessage = ({ data }) => self.postMessage(inspect(data));
