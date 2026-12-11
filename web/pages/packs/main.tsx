import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PacksApp } from "../../components/packs/PacksApp.tsx";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <PacksApp />
    </StrictMode>,
  );
}
