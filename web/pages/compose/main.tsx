import { createRoot } from "react-dom/client";
import { ComposeApp } from "../../components/compose/ComposeApp.tsx";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<ComposeApp />);
}
