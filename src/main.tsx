
  import { createRoot } from "react-dom/client";
  import App from "./app/App";
  import { initPwa } from "./app/lib/serviceWorker";
  import "./styles/index.css";
  import "./styles/effectiveness.css";

  createRoot(document.getElementById("root")!).render(<App />);
  initPwa();
  