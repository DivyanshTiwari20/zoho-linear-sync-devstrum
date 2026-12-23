import { describe, expect, it } from "vitest";
import {
  cutQuotedHistory,
  formatComment,
  formatDescription,
  formatEmailText,
  formatTitle,
  htmlToPlainText,
  senderLabel,
  truncateText,
} from "../src/format";

describe("htmlToPlainText", () => {
  it("removes scripts, styles, images, and tracking link targets", () => {
    const html = `
      <html><head><title>Hidden title</title><style>.x { color: red; }</style></head>
      <body>
        <script>alert("xss")</script>
        <p>Hello <b>there</b> &amp; welcome.</p>
        <img src="https://tracker.example.test/pixel.gif" width="1" height="1">
        <a href="https://tracker.example.test/click?email=user">Read more</a>
        <a href="https://tracker.example.test/click">https://tracker.example.test/click</a>
      </body></html>
    `;
    expect(htmlToPlainText(html)).toBe("Hello there & welcome.\nRead more");
  });

  it("keeps block structure and decodes common entities", () => {
    const html = "<div>First&nbsp;line</div><div>Second &lt;line&gt;<br>Third &#39;quoted&#39;</div>";
    expect(htmlToPlainText(html)).toBe("First line\nSecond <line>\nThird 'quoted'");
  });

  it("removes unclosed dangerous blocks instead of leaking their text", () => {
    const html = "<p>Visible</p><script>steal()</script><style>.x{}";
    const text = htmlToPlainText(html);
    expect(text).toBe("Visible");
    expect(text).not.toContain("steal");
  });
});

describe("cutQuotedHistory", () => {
  it("cuts common reply headers and quoted blocks", () => {
    expect(cutQuotedHistory("Thanks\n\nOn Mon, Jan 1, 2026 at 10:00 AM Person wrote:\n> old")).toBe(
      "Thanks",
    );
    expect(
      cutQuotedHistory("Thanks\n\nOn Mon, Jan 1, 2026 at 10:00 AM\nPerson <p@example.test> wrote:\nold"),
    ).toBe("Thanks");
    expect(cutQuotedHistory("Thanks\n\n-----Original Message-----\nold")).toBe("Thanks");
    expect(cutQuotedHistory("Thanks\n\nFrom: Person\nSent: Monday\nTo: Team\n\nold")).toBe(
      "Thanks",
    );
    expect(cutQuotedHistory("Thanks\n\n> old line 1\n> old line 2")).toBe("Thanks");
  });

  it("keeps normal content lines that start with From or a single quoted line", () => {
    expect(cutQuotedHistory("From: the support team, hello")).toBe("From: the support team, hello");
    expect(cutQuotedHistory("Please check > this comparison")).toBe("Please check > this comparison");
  });
});

describe("truncateText", () => {
  it("caps output and announces truncation", () => {
    const truncated = truncateText("a".repeat(11_000));
    expect(truncated.length).toBe(10_000);
    expect(truncated.endsWith("\n\n[Message truncated]")).toBe(true);
  });

  it("leaves short text unchanged", () => {
    expect(truncateText("short", 10)).toBe("short");
  });
});

describe("formatEmailText", () => {
  it("converts html and removes quoted history", () => {
    expect(
      formatEmailText(
        "<p>New reply</p><p>On Tue, Jan 2, 2026 Someone wrote:</p><blockquote>Old</blockquote>",
        "html",
      ),
    ).toBe("New reply");
  });

  it("keeps plain text unless html is indicated or detected", () => {
    expect(formatEmailText("Use <value> literally", "plainText")).toBe("Use <value> literally");
    expect(formatEmailText("<p>Detected html</p>")).toBe("Detected html");
    expect(formatEmailText("   ")).toBe("");
  });

  it("honours the max length", () => {
    const result = formatEmailText("x".repeat(200), "plainText", 80);
    expect(result.length).toBeLessThanOrEqual(80);
    expect(result).toContain("[Message truncated]");
  });
});

describe("formatTitle", () => {
  it("builds a trimmed title with the ticket number", () => {
    expect(formatTitle(123, "  Cannot   log in \n ")).toBe("[#123] Cannot log in");
    expect(formatTitle("456", "")).toBe("[#456] No subject");
    expect(formatTitle(undefined, "No number")).toBe("No number");
  });

  it("caps the title at 200 characters", () => {
    const title = formatTitle("1", "s".repeat(300));
    expect(title.length).toBe(200);
    expect(title.startsWith("[#1] s")).toBe(true);
  });
});

describe("description and comment formatting", () => {
  it("formats the description with a Zoho link and attachment note", () => {
    expect(
      formatDescription({
        clientName: "Example Client",
        ticketNumber: "123",
        ticketUrl: "https://desk.zoho.in/agent/example/tickets/123",
        firstEmailText: "First email body",
        attachmentCount: 2,
      }),
    ).toBe(
      "Client: Example Client\nTicket: #123\nZoho: https://desk.zoho.in/agent/example/tickets/123\nAttachments: 2 (see Zoho)\n\nFirst email body",
    );
  });

  it("omits the attachment note when there are none", () => {
    const description = formatDescription({
      clientName: "Example Client",
      ticketNumber: "123",
      ticketUrl: "https://desk.zoho.in/agent/example/tickets/123",
      firstEmailText: "",
      attachmentCount: 0,
    });
    expect(description).not.toContain("Attachments:");
    expect(description.endsWith("(No email text)")).toBe(true);
  });

  it("labels sender types safely", () => {
    expect(senderLabel("END_USER")).toBe("Client");
    expect(senderLabel("agent")).toBe("Team");
    expect(senderLabel("SYSTEM")).toBeNull();
    expect(senderLabel(undefined)).toBeNull();
  });

  it("formats comments with sender, time, body and attachments", () => {
    expect(
      formatComment({
        sender: "Client",
        time: "2026-01-02T03:04:05.000Z",
        body: "Reply body",
        attachmentCount: 1,
      }),
    ).toBe(
      "**Client** · 2026-01-02T03:04:05.000Z\n\nReply body\n\nAttachments: 1 (see Zoho)",
    );
    expect(
      formatComment({ sender: "Team", time: "t", body: "", attachmentCount: 0 }),
    ).toBe("**Team** · t\n\n(No text)");
  });
});
