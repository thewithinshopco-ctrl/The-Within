const form = document.querySelector("#signup-form");
const button = form.querySelector('button[type="submit"]');
const status = document.querySelector("#signup-status");
const confirmation = document.querySelector("#signup-saved");
let pendingSubmission;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.reportValidity() || button.disabled) return;

  const data = Object.fromEntries(new FormData(form));
  const contents = JSON.stringify(data);
  if (pendingSubmission?.contents !== contents) {
    pendingSubmission = { contents, requestId: crypto.randomUUID() };
  }

  status.textContent = "";
  button.disabled = true;
  button.textContent = "Signing up…";
  form.setAttribute("aria-busy", "true");
  try {
    const response = await fetch(form.action, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ ...data, requestId: pendingSubmission.requestId }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.status !== "saved") {
      if (response.status === 400) {
        status.textContent = "Check your email address and country, then try again.";
      } else if (response.status === 429) {
        status.textContent = "Please wait a few minutes before trying again.";
      } else {
        status.textContent = "We couldn’t confirm your signup. Please try again.";
      }
      return;
    }
    form.reset();
    form.hidden = true;
    confirmation.hidden = false;
    confirmation.querySelector("h2").focus();
  } catch {
    status.textContent = "We couldn’t confirm your signup. Please try again.";
  } finally {
    form.setAttribute("aria-busy", "false");
    button.disabled = false;
    button.textContent = "Sign up";
  }
});
