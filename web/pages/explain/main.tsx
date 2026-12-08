import { createRoot } from "react-dom/client";
import { ExplainApp } from "../../components/explain/ExplainApp.tsx";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<ExplainApp />);
}
