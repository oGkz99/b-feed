const refresh = document.querySelector('form[action="/refresh"]');
const statusNote = document.querySelector("#refill-status");

async function finishRefresh() {
  try {
    const response = await fetch("/collection-status", { cache: "no-store" });
    if (!response.ok) {
      throw new Error("収集状況を取得できません");
    }
    const { running } = await response.json();
    if (running) {
      setTimeout(finishRefresh, 1500);
      return;
    }
    const retry = document.createElement("input");
    retry.type = "hidden";
    retry.name = "retry";
    retry.value = "true";
    refresh.append(retry);
    refresh.requestSubmit();
  } catch {
    statusNote.textContent = "収集状況を確認できませんでした。「更新」で再試行できます。";
  }
}

setTimeout(finishRefresh, 1500);
