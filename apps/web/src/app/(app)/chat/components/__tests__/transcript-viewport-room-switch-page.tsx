import { renderSwitchPage } from "./render-switch-page";

export type { RoomSwitchFrame } from "./render-switch-page";

const host = document.createElement("div");
host.id = "fixture";
document.body.append(host);
renderSwitchPage(window.location.search);
