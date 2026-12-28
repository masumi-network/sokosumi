/**
 * Notification strings for the Sokosumi web push service worker.
 *
 * Loaded by `ably-push-sw.js` with `importScripts`, which runs it in the
 * worker's own global scope, so `MESSAGES` below is the same binding the
 * worker reads. Split out to keep the worker itself readable: the catalog is
 * data that changes whenever a translator edits a string, and the worker is
 * behaviour that changes when push does.
 *
 * Plain JavaScript for the same reason the worker is: the browser fetches
 * this file from `public/` as written, so it never passes through the
 * TypeScript build.
 */

/**
 * Copy of every notification string from apps/web/messages/<locale>.json.
 *
 * A service worker cannot reach next-intl, so this worker duplicates them.
 * Two shapes, because Core stores two: Job, Task and Chat come from
 * `Library.Notifications.<Group>` and are keyed `Notifications.<Group>.<key>`;
 * the system keys sit at the catalog root and Core stores them verbatim.
 *
 * Generated from the catalogs rather than typed by hand, and guarded by
 * `push-service-worker-messages.test.ts`, which fails when a catalog string
 * changes without this copy changing with it. SOK-876 replaces the whole copy
 * with the shared renderer.
 *
 * Written onto the global rather than declared, so the binding the worker
 * reads is the same one whether this file is imported by a browser or run
 * into a sandbox by the tests. A bare `const` here is also a variable no
 * other file in this directory can see, which reads as dead code.
 */
globalThis.MESSAGES = {
  en: {
    "Notifications.Job.completed": "{agentName} completed {jobName}",
    "Notifications.Job.failed": "{agentName} failed to complete {jobName}",
    "Notifications.Job.paymentFailed": "Payment failed for {jobName}",
    "Notifications.Job.inputRequired":
      "{agentName} needs your input for {jobName}",
    "Notifications.Job.refundResolved": "{jobName} was refunded",
    "Notifications.Job.disputeResolved": "Dispute resolved for {jobName}",
    "Notifications.Task.assigned": "You were assigned {taskName}",
    "Notifications.Task.participantAdded":
      "You were added to {taskName} as a participant",
    "Notifications.Task.inputRequired":
      "{coworkerName} needs your input for {taskName}",
    "Notifications.Task.approvalRequired":
      "{coworkerName} needs your approval for {taskName}",
    "Notifications.Task.authenticationRequired":
      "{coworkerName} needs authentication for {taskName}",
    "Notifications.Task.outOfCredits":
      "{coworkerName} ran out of credits for {taskName}",
    "Notifications.Task.completed": "{coworkerName} completed {taskName}",
    "Notifications.Task.seoCompleted": "Open SEO results for {taskName}.",
    "Notifications.Task.failed": "{coworkerName} failed to complete {taskName}",
    "Notifications.Task.canceled": "{taskName} was canceled",
    "Notifications.Task.overdue": "{taskName} is past its due date",
    "Notifications.Task.dueDateMovedLater":
      "The due date of {taskName} moved later",
    "Notifications.Task.scheduleRepaired":
      "The schedule for {taskName} was repaired",
    "Notifications.Task.scheduleRemovedByOperator":
      "The schedule for {taskName} was removed after review",
    "Notifications.Billing.lowBalance":
      "Your credits are running low: {credits} left",
    "Notifications.Billing.cusoLowCredits":
      "{cusoName} for {businessName} is running low: {credits} credits left",
    "Notifications.Billing.paymentFailed": "A subscription payment failed",
    "Notifications.Billing.creditsAdded":
      "{credits} credits were added to your balance",
    "Notifications.Billing.subscriptionEnding":
      "Your subscription ends when the current period does",
    "Notifications.Billing.thirdPartyCoworkerSpend":
      "{coworkerName} spent {credits} credits on {agentName} for {taskName}",
    "Notifications.Billing.coworkerCapWarning":
      "{coworkerName} reached {percent}% of its {window} credit cap ({spentCredits} / {limitCredits} credits)",
    "Notifications.Billing.coworkerCapReached":
      "{coworkerName} hit 100% of its {window} credit cap ({spentCredits} / {limitCredits} credits)",
    "Notifications.Billing.masumiDisputeWindowExpiring":
      "Less than 24 hours left to dispute {credits} credits paid by {coworkerName} on {taskName}",
    "Notifications.Billing.masumiDisputeRefunded":
      "{credits} credits were refunded from your Masumi dispute",
    "Notifications.Task.scheduleUpdatedByMember":
      "A teammate updated the schedule for {taskName}",
    "Notifications.Task.scheduleRemovedByMember":
      "A teammate removed the schedule for {taskName}",
    "Notifications.Task.scheduleSourceChangedByMember":
      "A teammate moved {taskName} to another calendar source",
    "Notifications.Task.scheduleOccurrenceChangedByMember":
      "A teammate changed an occurrence of {taskName}",
    "Notifications.Task.seoMonitorWorse":
      "{site}: the newest scheduled SEO result got worse. New failures: {newFailures}. Ranking drops: {drops}. Lost AI Overview citations: {lostCitations}.",
    "Notifications.Task.seoMonitorClicksDrop":
      "{site}: Search Console clicks fell from {clicksFrom} to {clicksTo} against the period before.",
    "Notifications.System.seoAdminCritical":
      "An SEO audit has a critical alert. Open the admin SEO alerts to check it.",
    "Notifications.Project.closed": "{projectName} is now closed",
    "Notifications.Project.closeFailed":
      "{projectName} could not finish closing",
    "Notifications.Mailbox.assigned":
      "{actorName} assigned you a thread in {mailboxName}",
    "Notifications.Mailbox.noteAdded":
      "{actorName} added a note to a thread in {mailboxName}",
    "Notifications.Mailbox.newMail": "New mail in {mailboxName}",
    "Notifications.Mailbox.assignedNewMail":
      "New mail in a thread assigned to you in {mailboxName}",
    "Notifications.Chat.mentioned": "{authorName} mentioned you in {roomName}",
    "Notifications.Chat.mentionedDirect":
      "{authorName} mentioned you in a direct message",
    "Notifications.Chat.directMessage": "{authorName} sent you a message",
    "Notifications.Chat.directMessages": "{count} messages from {authorName}",
    "Notifications.Chat.roomMessage":
      "{authorName} wrote in channel {roomName}",
    "Notifications.Chat.roomMessages": "{count} messages in channel {roomName}",
    "Notifications.Chat.roomMessageGroup":
      "{authorName} wrote in group {roomName}",
    "Notifications.Chat.roomMessagesGroup":
      "{count} messages in group {roomName}",
    "Notifications.Chat.roomMessageTitle": "{authorName} in channel {roomName}",
    "Notifications.Chat.roomMessageGroupTitle":
      "{authorName} in group {roomName}",
    "Notifications.Chat.mentionAll": "Everyone",
    "Notifications.Job.followUp": "{jobName} is still waiting for you",
    "Notifications.Task.followUp": "{taskName} is still waiting for you",
    "Notifications.Billing.followUp": "Your billing still needs your attention",
    "Notifications.Chat.mentionedFollowUp":
      "{authorName} is still waiting for you in {roomName}",
    "Notifications.Chat.mentionedDirectFollowUp":
      "{authorName} is still waiting for your reply",
    "Notifications.Chat.directMessageFollowUp":
      "{authorName} is still waiting for your reply",
    "notifications.vendorGrant.pending":
      "{vendorName} requested vendor access to your workspace",
    "notifications.coworkerAccess.pending":
      "{coworkerName} requested coworker early access to your workspace",
  },
  de: {
    "Notifications.Job.completed": "{agentName} hat {jobName} abgeschlossen",
    "Notifications.Job.failed":
      "{agentName} konnte {jobName} nicht abschließen",
    "Notifications.Job.paymentFailed": "Zahlung für {jobName} fehlgeschlagen",
    "Notifications.Job.inputRequired":
      "{agentName} benötigt deinen Input für {jobName}",
    "Notifications.Job.refundResolved": "{jobName} wurde erstattet",
    "Notifications.Job.disputeResolved": "Einspruch für {jobName} gelöst",
    "Notifications.Task.assigned": "Dir wurde {taskName} zugewiesen",
    "Notifications.Task.participantAdded":
      "Du wurdest als Teilnehmer zu {taskName} hinzugefügt",
    "Notifications.Task.inputRequired":
      "{coworkerName} benötigt deinen Input für {taskName}",
    "Notifications.Task.approvalRequired":
      "{coworkerName} benötigt deine Freigabe für {taskName}",
    "Notifications.Task.authenticationRequired":
      "{coworkerName} benötigt eine Authentifizierung für {taskName}",
    "Notifications.Task.outOfCredits":
      "{coworkerName} hat keine Credits mehr für {taskName}",
    "Notifications.Task.completed":
      "{coworkerName} hat {taskName} abgeschlossen",
    "Notifications.Task.seoCompleted": "SEO-Ergebnisse für {taskName} öffnen.",
    "Notifications.Task.failed":
      "{coworkerName} konnte {taskName} nicht abschließen",
    "Notifications.Task.canceled": "{taskName} wurde abgebrochen",
    "Notifications.Task.overdue": "{taskName} ist überfällig",
    "Notifications.Task.dueDateMovedLater":
      "Das Fälligkeitsdatum von {taskName} wurde nach hinten verschoben",
    "Notifications.Task.scheduleRepaired":
      "Der Zeitplan für {taskName} wurde repariert",
    "Notifications.Task.scheduleRemovedByOperator":
      "Der Zeitplan für {taskName} wurde nach der Prüfung entfernt",
    "Notifications.Billing.lowBalance":
      "Deine Credits werden knapp: noch {credits}",
    "Notifications.Billing.cusoLowCredits":
      "{cusoName} für {businessName} gehen die Credits aus: noch {credits}",
    "Notifications.Billing.paymentFailed":
      "Eine Abo-Zahlung ist fehlgeschlagen",
    "Notifications.Billing.creditsAdded":
      "{credits} Credits wurden deinem Guthaben hinzugefügt",
    "Notifications.Billing.subscriptionEnding":
      "Dein Abo endet mit der aktuellen Laufzeit",
    "Notifications.Billing.thirdPartyCoworkerSpend":
      "{coworkerName} hat {credits} Credits für {agentName} bei {taskName} ausgegeben",
    "Notifications.Billing.coworkerCapWarning":
      "{coworkerName} hat {percent} % seines {window}-Credit-Limits erreicht ({spentCredits} / {limitCredits} Credits)",
    "Notifications.Billing.coworkerCapReached":
      "{coworkerName} hat 100 % seines {window}-Credit-Limits erreicht ({spentCredits} / {limitCredits} Credits)",
    "Notifications.Billing.masumiDisputeWindowExpiring":
      "Weniger als 24 Stunden verbleiben für einen Einspruch zu {credits} Credits von {coworkerName} bei {taskName}",
    "Notifications.Billing.masumiDisputeRefunded":
      "{credits} Credits wurden aus deinem Masumi-Einspruch erstattet",
    "Notifications.Task.scheduleUpdatedByMember":
      "Ein Teammitglied hat den Zeitplan für {taskName} aktualisiert",
    "Notifications.Task.scheduleRemovedByMember":
      "Ein Teammitglied hat den Zeitplan für {taskName} entfernt",
    "Notifications.Task.scheduleSourceChangedByMember":
      "Ein Teammitglied hat {taskName} in eine andere Kalenderquelle verschoben",
    "Notifications.Task.scheduleOccurrenceChangedByMember":
      "Ein Teammitglied hat einen Termin von {taskName} geändert",
    "Notifications.Task.seoMonitorWorse":
      "{site}: Das neueste geplante SEO-Ergebnis ist schlechter. Neue Fehler: {newFailures}. Ranking-Verluste: {drops}. Verlorene Nennungen in der KI-Übersicht: {lostCitations}.",
    "Notifications.Task.seoMonitorClicksDrop":
      "{site}: Die Search-Console-Klicks sind gegenüber dem Zeitraum davor von {clicksFrom} auf {clicksTo} gesunken.",
    "Notifications.System.seoAdminCritical":
      "Ein SEO-Audit hat eine kritische Warnung. Öffne die SEO-Warnungen im Adminbereich, um sie zu prüfen.",
    "Notifications.Project.closed": "{projectName} ist jetzt geschlossen",
    "Notifications.Project.closeFailed":
      "{projectName} konnte nicht vollständig geschlossen werden",
    "Notifications.Mailbox.assigned":
      "{actorName} hat dir einen Verlauf in {mailboxName} zugewiesen",
    "Notifications.Mailbox.noteAdded":
      "{actorName} hat eine Notiz zu einem Verlauf in {mailboxName} hinzugefügt",
    "Notifications.Mailbox.newMail": "Neue E-Mail in {mailboxName}",
    "Notifications.Mailbox.assignedNewMail":
      "Neue E-Mail in einem dir zugewiesenen Verlauf in {mailboxName}",
    "Notifications.Chat.mentioned":
      "{authorName} hat dich in {roomName} erwähnt",
    "Notifications.Chat.mentionedDirect":
      "{authorName} hat dich in einer Direktnachricht erwähnt",
    "Notifications.Chat.directMessage":
      "{authorName} hat dir eine Nachricht gesendet",
    "Notifications.Chat.directMessages": "{count} Nachrichten von {authorName}",
    "Notifications.Chat.roomMessage":
      "{authorName} hat im Kanal {roomName} geschrieben",
    "Notifications.Chat.roomMessages":
      "{count} Nachrichten im Kanal {roomName}",
    "Notifications.Chat.roomMessageGroup":
      "{authorName} hat in der Gruppe {roomName} geschrieben",
    "Notifications.Chat.roomMessagesGroup":
      "{count} Nachrichten in der Gruppe {roomName}",
    "Notifications.Chat.roomMessageTitle": "{authorName} im Kanal {roomName}",
    "Notifications.Chat.roomMessageGroupTitle":
      "{authorName} in der Gruppe {roomName}",
    "Notifications.Chat.mentionAll": "Alle",
    "Notifications.Job.followUp": "{jobName} wartet weiterhin auf dich",
    "Notifications.Task.followUp": "{taskName} wartet weiterhin auf dich",
    "Notifications.Billing.followUp":
      "Deine Abrechnung braucht weiterhin deine Aufmerksamkeit",
    "Notifications.Chat.mentionedFollowUp":
      "{authorName} wartet weiterhin auf dich in {roomName}",
    "Notifications.Chat.mentionedDirectFollowUp":
      "{authorName} wartet weiterhin auf deine Antwort",
    "Notifications.Chat.directMessageFollowUp":
      "{authorName} wartet weiterhin auf deine Antwort",
    "notifications.vendorGrant.pending":
      "{vendorName} hat Vendor-Zugriff auf den Organisations-Workspace angefordert",
    "notifications.coworkerAccess.pending":
      "{coworkerName} hat Coworker-Early-Access für deinen Workspace angefordert",
  },
  es: {
    "Notifications.Job.completed": "{agentName} completó {jobName}",
    "Notifications.Job.failed": "{agentName} no pudo completar {jobName}",
    "Notifications.Job.paymentFailed": "Error de pago para {jobName}",
    "Notifications.Job.inputRequired":
      "{agentName} necesita tu input para {jobName}",
    "Notifications.Job.refundResolved": "{jobName} fue reembolsado",
    "Notifications.Job.disputeResolved": "Disputa resuelta para {jobName}",
    "Notifications.Task.assigned": "Se te asignó {taskName}",
    "Notifications.Task.participantAdded":
      "Te añadieron a {taskName} como participante",
    "Notifications.Task.inputRequired":
      "{coworkerName} necesita tu input para {taskName}",
    "Notifications.Task.approvalRequired":
      "{coworkerName} necesita tu aprobación para {taskName}",
    "Notifications.Task.authenticationRequired":
      "{coworkerName} necesita autenticación para {taskName}",
    "Notifications.Task.outOfCredits":
      "{coworkerName} se quedó sin créditos para {taskName}",
    "Notifications.Task.completed": "{coworkerName} completó {taskName}",
    "Notifications.Task.seoCompleted":
      "Abrir los resultados SEO de {taskName}.",
    "Notifications.Task.failed": "{coworkerName} no pudo completar {taskName}",
    "Notifications.Task.canceled": "{taskName} fue cancelado",
    "Notifications.Task.overdue": "{taskName} superó su fecha límite",
    "Notifications.Task.dueDateMovedLater":
      "La fecha límite de {taskName} se pospuso",
    "Notifications.Task.scheduleRepaired":
      "Se reparó la programación de {taskName}",
    "Notifications.Task.scheduleRemovedByOperator":
      "Se eliminó la programación de {taskName} después de revisarla",
    "Notifications.Billing.lowBalance":
      "Tus créditos se están agotando: quedan {credits}",
    "Notifications.Billing.cusoLowCredits":
      "A {cusoName} para {businessName} se le acaban los créditos: quedan {credits}",
    "Notifications.Billing.paymentFailed": "Un pago de suscripción falló",
    "Notifications.Billing.creditsAdded":
      "Se añadieron {credits} créditos a tu saldo",
    "Notifications.Billing.subscriptionEnding":
      "Tu suscripción termina al final del periodo actual",
    "Notifications.Billing.thirdPartyCoworkerSpend":
      "{coworkerName} gastó {credits} créditos en {agentName} para {taskName}",
    "Notifications.Billing.coworkerCapWarning":
      "{coworkerName} alcanzó el {percent} % de su límite de créditos de {window} ({spentCredits} / {limitCredits} créditos)",
    "Notifications.Billing.coworkerCapReached":
      "{coworkerName} llegó al 100 % de su límite de créditos de {window} ({spentCredits} / {limitCredits} créditos)",
    "Notifications.Billing.masumiDisputeWindowExpiring":
      "Quedan menos de 24 horas para disputar {credits} créditos pagados por {coworkerName} en {taskName}",
    "Notifications.Billing.masumiDisputeRefunded":
      "Se reembolsaron {credits} créditos de tu disputa Masumi",
    "Notifications.Task.scheduleUpdatedByMember":
      "Un miembro del equipo actualizó la programación de {taskName}",
    "Notifications.Task.scheduleRemovedByMember":
      "Un miembro del equipo eliminó la programación de {taskName}",
    "Notifications.Task.scheduleSourceChangedByMember":
      "Un miembro del equipo movió {taskName} a otra fuente de calendario",
    "Notifications.Task.scheduleOccurrenceChangedByMember":
      "Un miembro del equipo cambió una ocurrencia de {taskName}",
    "Notifications.Task.seoMonitorWorse":
      "{site}: el último resultado SEO programado empeoró. Fallos nuevos: {newFailures}. Caídas de posición: {drops}. Citas perdidas en AI Overview: {lostCitations}.",
    "Notifications.Task.seoMonitorClicksDrop":
      "{site}: los clics de Search Console bajaron de {clicksFrom} a {clicksTo} frente al periodo anterior.",
    "Notifications.System.seoAdminCritical":
      "Una auditoría SEO tiene una alerta crítica. Abre las alertas SEO de administración para revisarla.",
    "Notifications.Project.closed": "{projectName} ya está cerrado",
    "Notifications.Project.closeFailed":
      "{projectName} no pudo terminar de cerrarse",
    "Notifications.Mailbox.assigned":
      "{actorName} te asignó un hilo en {mailboxName}",
    "Notifications.Mailbox.noteAdded":
      "{actorName} añadió una nota a un hilo en {mailboxName}",
    "Notifications.Mailbox.newMail": "Correo nuevo en {mailboxName}",
    "Notifications.Mailbox.assignedNewMail":
      "Correo nuevo en un hilo que tienes asignado en {mailboxName}",
    "Notifications.Chat.mentioned": "{authorName} te mencionó en {roomName}",
    "Notifications.Chat.mentionedDirect":
      "{authorName} te mencionó en un mensaje directo",
    "Notifications.Chat.directMessage": "{authorName} te envió un mensaje",
    "Notifications.Chat.directMessages": "{count} mensajes de {authorName}",
    "Notifications.Chat.roomMessage":
      "{authorName} escribió en el canal {roomName}",
    "Notifications.Chat.roomMessages":
      "{count} mensajes en el canal {roomName}",
    "Notifications.Chat.roomMessageGroup":
      "{authorName} escribió en el grupo {roomName}",
    "Notifications.Chat.roomMessagesGroup":
      "{count} mensajes en el grupo {roomName}",
    "Notifications.Chat.roomMessageTitle":
      "{authorName} en el canal {roomName}",
    "Notifications.Chat.roomMessageGroupTitle":
      "{authorName} en el grupo {roomName}",
    "Notifications.Chat.mentionAll": "Todos",
    "Notifications.Job.followUp": "{jobName} sigue esperándote",
    "Notifications.Task.followUp": "{taskName} sigue esperándote",
    "Notifications.Billing.followUp":
      "Tu facturación sigue necesitando tu atención",
    "Notifications.Chat.mentionedFollowUp":
      "{authorName} sigue esperándote en {roomName}",
    "Notifications.Chat.mentionedDirectFollowUp":
      "{authorName} sigue esperando tu respuesta",
    "Notifications.Chat.directMessageFollowUp":
      "{authorName} sigue esperando tu respuesta",
    "notifications.vendorGrant.pending":
      "{vendorName} solicitó acceso de proveedor al workspace de la organización",
    "notifications.coworkerAccess.pending":
      "{coworkerName} solicitó acceso anticipado de coworker a tu espacio de trabajo",
  },
};
