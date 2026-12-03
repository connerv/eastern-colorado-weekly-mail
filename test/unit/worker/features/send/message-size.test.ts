import {
  base64MimeBytes,
  estimatedMessageBytes,
  maxEncodedMessageBytes,
  requireMessageSize,
  requireSendableMessageSize
} from "@worker/features/send/message-size";
import { describe, expect, it } from "vitest";

const mib = 1024 * 1024;

describe("message size", () => {
  it("counts base64 and its line breaks", () => {
    expect(base64MimeBytes(0)).toBe(0);
    expect(base64MimeBytes(3)).toBe(6);
    expect(base64MimeBytes(57)).toBe(78);
    expect(base64MimeBytes(58)).toBe(84);
  });

  it("counts every body part and file after encoding", () => {
    const small = estimatedMessageBytes({ text: "Hi" }, []);
    const withHtml = estimatedMessageBytes({ text: "Hi", html: "<p>Hi</p>" }, []);
    const withFile = estimatedMessageBytes({ text: "Hi" }, [3 * mib]);
    expect(withHtml).toBeGreaterThan(small);
    expect(withFile - small).toBeGreaterThanOrEqual(base64MimeBytes(3 * mib));
    // Multibyte text counts as UTF-8 bytes, not characters.
    expect(estimatedMessageBytes({ text: "é".repeat(3000) }, [])).toBeGreaterThan(
      estimatedMessageBytes({ text: "e".repeat(3000) }, [])
    );
  });

  it("allows 3 MiB of files and refuses more", () => {
    expect(() =>
      requireSendableMessageSize({ text: "Hi" }, [{ sizeBytes: 3 * mib }])
    ).not.toThrow();
    expect(estimatedMessageBytes({ text: "Hi" }, [3 * mib])).toBeLessThanOrEqual(
      maxEncodedMessageBytes
    );
    expect(() => requireSendableMessageSize({ text: "Hi" }, [{ sizeBytes: 4 * mib }])).toThrowError(
      expect.objectContaining({ code: "ATTACHMENTS_TOO_LARGE", status: 413 })
    );
  });

  it("counts headers at their real size", () => {
    const references = Array.from({ length: 10_000 }, (_, index) => `<m${index}@example.com>`).join(
      " "
    );
    const plain = estimatedMessageBytes({ text: "Hi" }, []);
    const threaded = { text: "Hi", subject: "Re: Plan", headers: { References: references } };
    expect(estimatedMessageBytes(threaded, [])).toBeGreaterThan(plain + references.length);
    // Attachments and bodies are parts, not headers, so they count once.
    const withFiles = { text: "Hi", attachments: [{ content: "x".repeat(1000) }] };
    expect(estimatedMessageBytes(withFiles, [])).toBe(plain);
    // 3 MiB of files fits with a short thread and does not fit with 1 MiB of References.
    const longThread = { text: "Hi", headers: { References: "x".repeat(1024 * 1024) } };
    expect(() =>
      requireSendableMessageSize({ text: "Hi" }, [{ sizeBytes: 3 * mib }])
    ).not.toThrow();
    expect(() => requireSendableMessageSize(longThread, [{ sizeBytes: 3 * mib }])).toThrowError(
      expect.objectContaining({ code: "ATTACHMENTS_TOO_LARGE" })
    );
  });

  it("counts large bodies toward the same limit", () => {
    const html = `<p>${"x".repeat(2 * mib)}</p>`;
    expect(() =>
      requireSendableMessageSize({ text: "Hi", html }, [{ sizeBytes: 3 * mib }])
    ).toThrowError(expect.objectContaining({ code: "ATTACHMENTS_TOO_LARGE" }));
  });
});

const message = {
  from: "news@example.com",
  to: ["reader@example.net"],
  subject: "Fixture",
  text: "Hello"
};
const file = (bytes: number, inline = false): EmailAttachment =>
  inline
    ? {
        disposition: "inline",
        contentId: "fixture@example.com",
        filename: "image.png",
        type: "image/png",
        content: new Uint8Array(bytes).buffer
      }
    : {
        disposition: "attachment",
        filename: "report.pdf",
        type: "application/pdf",
        content: new Uint8Array(bytes).buffer
      };

describe("outgoing message size preflight", () => {
  it("allows a normal message with 3 MiB of binary files and a small body", () => {
    expect(() =>
      requireMessageSize({
        ...message,
        attachments: [file(2 * 1024 * 1024), file(1024 * 1024, true)]
      })
    ).not.toThrow();
  });
  it("counts base64 expansion before submitting a file near 4 MiB", () => {
    expect(() => requireMessageSize({ ...message, attachments: [file(4 * 1024 * 1024)] })).toThrow(
      /too large/
    );
  });
  it("counts the UTF-8 body, HTML and inline images together", () => {
    const body = "😀".repeat(40_000);
    expect(() =>
      requireMessageSize({
        ...message,
        text: body,
        html: `<p>${body}</p>`,
        attachments: [file(3 * 1024 * 1024, true)]
      })
    ).toThrow(/sharing links/);
    expect(() =>
      requireMessageSize({
        ...message,
        text: "a".repeat(40_000),
        html: `<p>${"a".repeat(40_000)}</p>`,
        attachments: [file(3 * 1024 * 1024)]
      })
    ).not.toThrow();
  });
  it("also budgets base64 string attachments", () => {
    expect(() =>
      requireMessageSize({
        ...message,
        attachments: [{ ...file(0), content: "A".repeat(5 * 1024 * 1024) }]
      })
    ).toThrow(/too large/);
  });
});
