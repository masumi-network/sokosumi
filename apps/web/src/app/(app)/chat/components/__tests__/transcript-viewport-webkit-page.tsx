import { renderTranscriptPage, walk } from "./render-transcript-page";

export type { TranscriptWalkResult } from "./render-transcript-page";

const host = document.createElement("div");
host.id = "fixture";
document.body.append(host);
renderTranscriptPage(window.location.search);
if (window.location.search === "")
  void walk().then((result) => {
    document.body.dataset.walk = JSON.stringify(result);
  });
