import { createRoot } from "react-dom/client";
import { ImportApp } from "../../components/import/ImportApp.tsx";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<ImportApp />);
}
