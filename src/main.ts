import { bootstrap } from "./app/bootstrap";
import { mountInkLayer } from "./app/ink";

mountInkLayer(document.body);
bootstrap(document.getElementById("app"));
