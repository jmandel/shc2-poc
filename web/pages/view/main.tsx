import { createRoot } from "react-dom/client";
import { ViewerApp } from "../../components/viewer/ViewerApp.tsx";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<ViewerApp />);
}
