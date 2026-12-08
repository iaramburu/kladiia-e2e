// A stand-in for the AI provider of the throwaway environment: it speaks the Messages API of Anthropic (POST /v1/messages) with canned answers, so the flows that use a
// model run for real without any key, any network or any cost. It answers by what the request asks for (the output schema that Spring AI adds to the prompt names the fields).
// GET /_stats says how many requests it got and the last one, for the tests.
import http from "node:http";

let requests = 0;
let last = null;
let images = []; // the images of the last request that carried any, as they arrived

function textOf(body) {
  const parts = [];
  const add = (value) => {
    if (typeof value === "string") parts.push(value);
    else if (Array.isArray(value)) value.forEach(add);
    else if (value && typeof value === "object") {
      if (typeof value.text === "string") parts.push(value.text);
      if (value.content !== undefined) add(value.content);
    }
  };
  add(body.system);
  add(body.messages);
  return parts.join("\n");
}

function imagesOf(value) {
  if (Array.isArray(value)) return value.flatMap(imagesOf);
  if (!value || typeof value !== "object") return [];
  if (value.type === "image" && value.source?.data) return [{ mediaType: value.source.media_type, data: value.source.data }];
  return imagesOf(value.content);
}

function answerFor(prompt, withImage) {
  if (withImage) return JSON.stringify({ description: "A bookshelf with open shelves", widthMm: null, depthMm: null, heightMm: null, thicknessMm: null });
  if (prompt.includes("furnitureName") && prompt.includes("steps")) return JSON.stringify({ intent: "CREATE", furnitureName: "Bookshelf", steps: [] });
  if (prompt.includes('"reply"') && prompt.includes('"ready"')) {
    return JSON.stringify({ reply: "Understood: a bookshelf of 800 by 300 by 1800 mm.", ready: true, brief: "a small bookshelf", widthMm: 800, depthMm: 300, heightMm: 1800, thicknessMm: 18 });
  }
  return "Done.";
}

http.createServer((request, response) => {
  if (request.method === "GET" && request.url === "/_stats") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ requests, last, images }));
    return;
  }
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    if (request.method !== "POST" || !request.url?.startsWith("/v1/messages")) {
      response.writeHead(404).end();
      return;
    }
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      /* an empty or broken body is answered all the same */
    }
    requests++;
    const prompt = textOf(body);
    const seen = imagesOf(body.messages);
    if (seen.length) images = seen;
    last = { model: body.model, tools: (body.tools ?? []).length, promptLength: prompt.length };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      id: `msg_e2e_${requests}`, type: "message", role: "assistant", model: body.model ?? "claude-sonnet-5-5",
      content: [{ type: "text", text: answerFor(prompt, seen.length > 0) }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 1500, output_tokens: 500 },
    }));
  });
}).listen(8089, "0.0.0.0");
