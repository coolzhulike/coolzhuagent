// 一次用户操作只能选择一次写入通道。服务可能已经接纳请求，断流后只允许读收据。
window.CoolzhuChatDelivery = (() => {
  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function receiptUrl(payload) {
    const query = new URLSearchParams({
      expected_workspace_id: payload.expected_workspace_id,
      session_id: payload.session_id || "",
      chat_room_id: payload.chat_room_id || "",
      target_agent_ids: JSON.stringify(payload.target_agent_ids),
    });
    return "/api/chat/submissions/" + encodeURIComponent(payload.client_message_id) + "?" + query;
  }

  function parseFrame(frame) {
    let event = "message";
    const data = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return null;
    try {
      return { event, data: JSON.parse(data.join("\n")) };
    } catch {
      throw new Error("无法解析聊天事件");
    }
  }

  async function stream(payload, signal, onEvent) {
    const response = await fetch("/api/chat/send/stream", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const error = new Error(data?.error || response.statusText || "流式接口不可用");
      error.rejected = response.status >= 400 && response.status < 500;
      throw error;
    }
    if (!response.body) throw new Error("服务端未返回事件流");
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = done ? "" : frames.pop();
        for (const frame of frames) {
          const event = parseFrame(frame);
          if (!event) continue;
          onEvent(event);
          // done 已是本轮终态，代理可能长时间保持连接。
          if (event.event === "done" && event.data) return event.data;
        }
        if (done) throw new Error("服务端未发送 done 事件，流式通道提前结束");
      }
    } finally {
      // 不等待代理返回关闭确认。
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  return { newId, receiptUrl, stream };
})();
