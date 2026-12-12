import { bootstrap } from "./app/bootstrap";
import { mountBrush } from "./app/brush";
import { mountInkLayer } from "./app/ink";

const app = document.getElementById("app");
mountInkLayer(document.body);
if (app) mountBrush(app);
bootstrap(app);
