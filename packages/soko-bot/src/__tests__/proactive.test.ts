import { describe, expect, it } from "vitest";
import { isSokoBotSilentAnswer } from "../proactive";

describe("isSokoBotSilentAnswer", () => {
  it.each([
    null,
    undefined,
    "",
    "   \n\t  ",
    "Nothing to add.",
    "Nothing to add",
    "  nothing to add.  ",
    "Nothing new worth flagging.",
    "Nothing new worth flagging",
    "Nichts hinzuzufügen.",
    "Nichts hinzuzufügen",
    "NICHTS HINZUZUFÜGEN.",
    "Nichts Neues.",
    "nichts neues",
    "Keine Neuigkeiten.",
    "keine neuigkeiten",
    "Nada que agregar.",
    "nada que agregar",
    "Nada que añadir.",
    "NADA QUE AÑADIR.",
    "Sin novedades.",
    "sin novedades",
  ])("treats exact silent sentinel %j as silent", (answer) => {
    expect(isSokoBotSilentAnswer(answer)).toBe(true);
  });

  it.each([
    "Nothing to add right now, still waiting on Sarah.",
    "Nichts Neues, außer dass die Kampagne pausiert wurde.",
    "Keine Neuigkeiten zu Arvemo, aber dein Termin startet in 10 Minuten.",
    "Sin novedades en correo, revisa la tarea SOK-12.",
    "Nothing to add..",
    "Done.",
    "OK",
    "Keine neuen Marketingänderungen. Offene Frage von gestern: Sollen wir Budget erhöhen?",
  ])("does not swallow real answer %j", (answer) => {
    expect(isSokoBotSilentAnswer(answer)).toBe(false);
  });
});
