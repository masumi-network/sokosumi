#if os(macOS)
  import AppKit
  import CoreAPI
  import OpenAPIRuntime
  @testable import Sokosumi
  import SokosumiAuth
  import SokosumiChat
  import SokosumiWorkspace
  import SwiftUI
  import Testing

  extension NativeWindowTests {
    /// Since web #5617 (`isMentionThoughtShell`) the transcript keeps a Soko Bot's bodiless mention
    /// shell as it keeps a coworker's, so the live Thinking (clock and tool-step beats) and "Failed to reply"
    /// with the mentioner's Retry show in the room. The rows themselves are the Thought view's and mention retry's, unchanged.
    @MainActor struct SokoBotShellTranscriptTests {
      private static let reader = Components.Schemas.ChatRoomUserParticipant(id: "user_1", name: "Ada Lovelace", email: "ada@example.com", presence: .online)
      private static let sokoBot = Components.Schemas.ChatRoomMessageSender.case3(.init(_type: .sokoBot, sokoBot: .init(
        id: "bot_1", name: "Soko", caption: "Ada's personal assistant", image: nil, avatarSeed: "orb:user_1", ownerUserId: "user_1", scope: .personal, presence: .online
      )))

      private static func message(_ id: String, content: String, sender: Components.Schemas.ChatRoomMessageSender,
                                  seconds: TimeInterval, metadata: [String: any Sendable]?) throws -> Components.Schemas.ChatRoomMessage {
        try .init(
          id: id,
          roomId: "room",
          parentMessageId: nil,
          content: content,
          createdAt: Date(timeIntervalSince1970: 1_788_868_800 + seconds),
          deletedAt: nil,
          editedAt: nil,
          sender: sender,
          mentions: [],
          reactions: [],
          threadReplyCount: 0,
          threadLastReplyAt: nil,
          metadata: metadata.map { try .init(additionalProperties: $0.mapValues { try OpenAPIValueContainer(unvalidatedValue: $0) }) },
          quote: nil,
          membership: nil,
          unfurls: nil
        )
      }

      /// The room as Core leaves it: Ada's two requests, the placeholder of the turn still running (Core's
      /// `publishSokoBotChatProgress`, clock started nine seconds ago) and the failed turn (`persistSokoBotChatTurn`).
      private static func persisted() throws -> [Components.Schemas.ChatRoomMessage] {
        let ada = Components.Schemas.ChatRoomMessageSender.case1(.init(_type: .user, user: reader))
        let start = Int((Date().timeIntervalSince1970 - 9) * 1000)
        return try [
          message("source_1", content: "@Soko what's on tomorrow?", sender: ada, seconds: 0, metadata: nil),
          message("failed", content: "", sender: sokoBot, seconds: 1, metadata: [
            "in_reply_to_message_id": "source_1", "mention_id": "mention_1", "mention_failed": true,
            "mention_failure": ["kind": "ai_budget_exceeded"], "soko_bot": ["turn_id": "turn_1"]
          ]),
          message("source_2", content: "@Soko create a Task for Elena to review the draft", sender: ada, seconds: 60, metadata: nil),
          message("placeholder", content: "", sender: sokoBot, seconds: 61, metadata: [
            "in_reply_to_message_id": "source_2", "mention_id": "mention_2", "streaming": true,
            "reasoning": [["type": "reasoning", "text": "Finding Coworkers"], ["type": "reasoning", "text": "Creating a Task"]],
            "thought_timing_ms": ["start": start], "soko_bot": ["turn_id": "turn_2"]
          ])
        ]
      }

      /// Runs on CI, where Vision does not: both shells reach the transcript the room view lists.
      @Test func theRoomListsBothSokoBotShells() throws {
        #expect(try displayedTranscript(messages: Self.persisted(), shells: []).map(\.id) == ["source_1", "failed", "source_2", "placeholder"])
      }

      @Test func theFailedShellShowsTheUsageLimit() throws {
        let failed = try #require(Self.persisted().first { $0.id == "failed" })
        #expect(transcriptRow(failed).body == [.failedMention(aiBudgetExceeded: true, isSokoBot: true)])
      }

      @Test func anUnknownFailureUsesTheAssistantFallback() throws {
        let failed = try Self.message("failed", content: "", sender: Self.sokoBot, seconds: 1, metadata: [
          "mention_failed": true, "mention_id": "mention_1",
          "mention_failure": ["kind": "GatewayInternalServerError", "message": "Raw provider diagnostic"]
        ])
        #expect(transcriptRow(failed).body == [.failedMention(aiBudgetExceeded: false, isSokoBot: true)])
      }

      @Test func aFailedBackgroundRunUsesTheAssistantFallback() throws {
        let failed = try Self.message("background", content: "Raw provider diagnostic", sender: Self.sokoBot, seconds: 1, metadata: [
          "soko_bot": ["turn_id": "turn_1", "background_run_title": "Review", "background_failure_kind": "unknown"]
        ])
        #expect(transcriptRow(failed).body == [
          .thought(startedAt: failed.createdAt, shellWorking: false),
          .backgroundFailure(title: "Review", kind: .unknown)
        ])
      }

      @Test(arguments: [false, true])
      func rendersTheShellsInTheTranscript(dark: Bool) async throws {
        let rows = try displayedTranscript(messages: Self.persisted(), shells: [])
        let content = VStack(alignment: .leading, spacing: 12) {
          ForEach(rows, id: \.id) { row in
            MessageRowView(message: row, row: transcriptRow(row), outbound: nil,
                           perform: { _ in nil }, canRetryMention: row.id == "failed", horizontalInset: 12)
          }
        }
        .padding(.vertical, 12)
        let host = NSHostingView(rootView: AnyView(content
            .frame(width: 520, alignment: .leading)
            .background(.background)
            .environmentObject(WorkspaceState()).environmentObject(AuthState())
            .environment(\.colorScheme, dark ? .dark : .light)))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFront(nil)
        defer { window.orderOut(nil) }
        for _ in 0 ..< 10 {
          host.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(20))
        }
        let bitmap = try fittedBitmap(of: host, in: window)
        try Attachment.record(#require(bitmap.representation(using: .png, properties: [:])), named: "soko-bot-shells-\(dark ? "dark" : "light").png")
        let background = try #require(bitmap.colorAt(x: 2, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.deviceRGB))
        #expect(background.alphaComponent == 1, "Hosted over the window background: alpha \(background.alphaComponent)")
        #expect(dark ? background.brightnessComponent < 0.5 : background.brightnessComponent > 0.5)
        // Vision reads text only on a local run (the CI runner returns nil); the transcript test carries the rest.
        guard let lines = try RoomThreadOverviewGroupsViewTests.recognizedText(in: bitmap) else { return }
        let texts = lines.map(\.text)
        for expected in ["what's on tomorrow", "Failed to reply", "reached its usage limit", "Retry", "create a Task", "Thinking", "Finding Coworkers", "Creating a Task"] {
          #expect(texts.contains { $0.contains(expected) }, "\(expected) in \(texts)")
        }
      }
    }
  }
#endif
