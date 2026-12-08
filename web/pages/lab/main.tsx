import { createRoot } from "react-dom/client";
import { LabApp } from "../../components/lab/LabApp.tsx";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<LabApp />);
}
