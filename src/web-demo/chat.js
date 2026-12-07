const identify = document.querySelector("#identify");
const verify = document.querySelector("#verify");
const chat = document.querySelector("#chat");
const ask = document.querySelector("#ask");
const member = document.querySelector("#member");
const mobile = document.querySelector("#mobile");
const coreMode = document.body.dataset.coreMode === "true";
const otp = document.querySelector("#otp");
const question = document.querySelector("#question");
const logout = document.querySelector("#logout");
const fixtures = document.querySelector("#fixtures");
const picks = document.querySelectorAll(".pick");
const suggestions = document.querySelectorAll(".suggestion");
const stageHeading = document.querySelector("#stage");
const status = document.querySelector("#status");
const error = document.querySelector("#error");
const messages = document.querySelector("#messages");
const challenges = "/v1/member-auth/challenges";
const opaqueId = /^[A-Za-z0-9_-]{43}$/;
const failure = "في مشكلة في الاتصال بخدمة التجربة. جرّب تاني بعد شوية.";
const expired = "انتهت الجلسة أو بقت غير صالحة. اتحقق برقم العضوية من جديد.";
const chatTimeoutMs = Number(ask.dataset.chatTimeoutMs);
const logoutTimeoutMs = 12_000;
const logoutRetryWindowMs = 60_000;
if (coreMode) {
  document.querySelector("#member-label").textContent = "رقم كارت الحساب التجريبي";
  document.querySelector("#identify-hint").textContent = "استخدم بيانات الحساب التجريبي المصرّح به.";
  document.querySelector("#otp-hint").textContent = "ادخل الرمز اللي استلمته من قناة الاختبار المعتمدة.";
  document.querySelector("#mobile-field").hidden = false;
  member.maxLength = 64;
  member.removeAttribute("placeholder");
  mobile.required = true;
  otp.type = "password";
}
const stages = {
  identify: { panel: identify, title: "ابدأ برقم العضوية", input: member },
  verify: { panel: verify, title: "تحقق من العضوية", input: otp },
  chat: { panel: chat, title: "محادثة التغطية", input: question }
};

let stage = "identify";
let challengeId = "";
let session;
let expiryTimer;
let pending;
let logoutRetry;
let logoutRetryTimer;
let activeChoices;
let choicesTimer;

function clearChoices() {
  clearTimeout(choicesTimer);
  activeChoices?.remove();
  activeChoices = undefined;
}

function updateControls() {
  logout.hidden = stage !== "chat" && !logoutRetry;
  logout.textContent = logoutRetry ? "إعادة محاولة تسجيل الخروج" : "تسجيل الخروج";
  for (const control of document.querySelectorAll(".journey input, .journey button, .pick")) {
    control.disabled = Boolean(pending || logoutRetry && control !== logout);
  }
}

function showStage(next) {
  stage = next;
  for (const [key, { panel }] of Object.entries(stages)) {
    panel.hidden = key !== next;
    const step = document.querySelector("#" + key + "-step");
    if (key === next) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  }
  stageHeading.textContent = stages[next].title;
  if (fixtures) fixtures.hidden = next === "chat";
  for (const pick of picks) pick.hidden = next !== "identify";
  status.textContent = "";
  error.textContent = "";
}

function clearLogoutRetry() {
  clearTimeout(logoutRetryTimer);
  logoutRetry = undefined;
}

function clearSession() {
  pending?.abort();
  pending = undefined;
  clearTimeout(expiryTimer);
  clearLogoutRetry();
  clearChoices();
  session = undefined;
  challengeId = "";
  identify.reset();
  verify.reset();
  otp.removeAttribute("aria-invalid");
  ask.reset();
  messages.replaceChildren();
  showStage("identify");
  updateControls();
}

function endSession() {
  clearSession();
  error.textContent = expired;
  member.focus();
}

function hasActiveSession() {
  if (session && session.expiresAt > Date.now()) return true;
  endSession();
  return false;
}

async function post(path, body, signal, token) {
  const headers = { "content-type": "application/json" };
  if (token) {
    if (coreMode) headers.authorization = "Bearer " + token;
    else headers["x-demo-session"] = token;
  }
  const response = await fetch(path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal
  });
  return { status: response.status, data: await response.json() };
}

async function runRequest(loading, action, onFailure = failure, timeoutMs = 8_000) {
  if (pending) return;
  const initialStage = stage;
  const controller = new AbortController();
  let completeMessage;
  pending = controller;
  updateControls();
  status.textContent = loading;
  error.textContent = "";
  try {
    completeMessage = await action(AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]));
  } catch {
    if (pending === controller) error.textContent = onFailure;
  } finally {
    if (pending === controller) {
      pending = undefined;
      status.textContent = completeMessage ?? "";
      updateControls();
      if (stage !== initialStage || document.activeElement === document.body) {
        (logoutRetry ? logout : stages[stage].input).focus();
      }
    }
  }
}

function appendMessage(author, content) {
  const message = document.createElement("li");
  message.className = author === "member" ? "message member" : "message";
  const name = document.createElement("strong");
  name.textContent = author === "member" ? "أنت" : coreMode ? "رد الاستعلام" : "رد المحاكاة";
  const text = document.createElement("p");
  text.dir = "auto";
  text.textContent = content;
  message.append(name, text);
  messages.append(message);
  messages.scrollTop = messages.scrollHeight;
  return message;
}

function appendChoices(parent, choices) {
  if (!coreMode || !/^[A-Za-z0-9_-]{22}$/.test(choices?.id) || !Number.isFinite(choices.expiresAt) ||
      choices.expiresAt <= Date.now() || !Array.isArray(choices.services) ||
      choices.services.length < 2 || choices.services.length > 6 || !choices.services.every((service) =>
        typeof service?.serviceName === "string" && typeof service.serviceCode === "string")) return;
  const list = document.createElement("ol");
  list.className = "service-choices";
  for (const [index, service] of choices.services.entries()) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    const label = document.createElement("bdi");
    label.textContent = service.serviceName;
    const code = document.createElement("bdi");
    code.textContent = service.serviceCode;
    code.className = "service-choice-code";
    button.append(document.createTextNode(String(index + 1) + ". "), label, code);
    button.addEventListener("click", () => {
      if (activeChoices === list && choices.expiresAt > Date.now()) {
        sendQuestion(String(index + 1), choices.id, service.serviceName);
      }
    });
    item.append(button);
    list.append(item);
  }
  activeChoices = list;
  parent.append(list);
  choicesTimer = setTimeout(clearChoices, choices.expiresAt - Date.now());
  messages.scrollTop += parent.getBoundingClientRect().top - messages.getBoundingClientRect().top;
}

for (const pick of picks) {
  pick.addEventListener("click", () => {
    member.value = pick.value;
    member.focus();
  });
}

identify.addEventListener("submit", (event) => {
  event.preventDefault();
  const memberIdentifier = member.value.trim();
  const mobileNumber = mobile.value.trim();
  if (coreMode && (!/^[A-Za-z0-9_-]{1,64}$/.test(memberIdentifier) || !/^\+?[0-9]{8,15}$/.test(mobileNumber))) {
    error.textContent = "اكتب رقم الكارت ورقم الموبايل التجريبيين بالصيغة المعتمدة.";
    return;
  }
  if (!coreMode && !/^M-DEMO-[0-9]{3}$/i.test(memberIdentifier)) {
    error.textContent = "اكتب رقم عضوية تجريبي بالصيغة M-DEMO-001.";
    member.focus();
    return;
  }
  void runRequest("جاري تجهيز التحقق…", async (signal) => {
    const payload = coreMode ? { cardNumber: memberIdentifier, mobileNumber } : { memberIdentifier };
    const reply = await post(challenges, payload, signal);
    if (signal.aborted) return;
    if (reply.status === 429) {
      error.textContent = "استنى شوية قبل ما تطلب رمز تحقق جديد.";
      return;
    }
    if (reply.status !== 202 || !opaqueId.test(reply.data.challengeId)) throw new Error();
    challengeId = reply.data.challengeId;
    showStage("verify");
  });
});

verify.addEventListener("submit", (event) => {
  event.preventDefault();
  const oneTimeCode = otp.value;
  void runRequest("جاري التحقق من الرمز…", async (signal) => {
    if (coreMode) otp.value = "";
    const reply = await post(challenges + "/" + challengeId + "/verify", { oneTimeCode }, signal);
    otp.value = "";
    if (signal.aborted) return;
    if (reply.status === 401) {
      otp.setAttribute("aria-invalid", "true");
      error.textContent = "التحقق ما تمّش. راجع الرمز. لو المحاولة انتهت، ارجع لرقم العضوية وابدأ من جديد بعد شوية.";
      return;
    }
    const expiresAt = Date.parse(reply.data.sessionExpiresAt);
    if (reply.status !== 200 || !opaqueId.test(reply.data.sessionToken) || !Number.isFinite(expiresAt)) throw new Error();
    session = { token: reply.data.sessionToken, expiresAt };
    challengeId = "";
    if (!hasActiveSession()) return;
    expiryTimer = setTimeout(endSession, expiresAt - Date.now());
    showStage("chat");
    if (coreMode) identify.reset();
    appendMessage("demo", coreMode ? "تم التحقق. اسأل عن تغطية خدمة طبية بالاسم أو الكود." :
      "تم التحقق. اسأل عن الرنين المغناطيسي أو صورة الدم الكاملة أو الأشعة السينية.");
  });
});

otp.addEventListener("input", () => otp.removeAttribute("aria-invalid"));
document.querySelector("#back").addEventListener("click", () => {
  challengeId = "";
  verify.reset();
  otp.removeAttribute("aria-invalid");
  showStage("identify");
  status.textContent = "لو طلبت التحقق من نفس الحساب، استنى ٣٠ ثانية بين الطلبات.";
  member.focus();
});

for (const suggestion of suggestions) {
  suggestion.addEventListener("click", () => {
    question.value = suggestion.textContent;
    question.focus();
  });
}

ask.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!hasActiveSession()) return;
  const message = question.value.trim();
  if (!message) {
    error.textContent = "اكتب سؤال عن التغطية الأول.";
    question.focus();
    return;
  }
  sendQuestion(message);
});

function sendQuestion(message, choiceSetId, displayMessage = message) {
  if (pending || !hasActiveSession()) return;
  void runRequest("جاري الاستعلام عن التغطية…", async (signal) => {
    const reply = await post("/v1/chat", { message, choiceSetId }, signal, session.token);
    if (signal.aborted) return;
    if (!hasActiveSession()) return;
    if (reply.status === 401) {
      if (coreMode) requestLogout(session, expired);
      else endSession();
      return;
    }
    clearChoices();
    if (reply.status === 400 && reply.data.code === "PRIVATE_INPUT" && typeof reply.data.answer === "string") {
      question.value = "";
      error.textContent = reply.data.answer;
      return;
    }
    if (reply.status !== 200 || typeof reply.data.answer !== "string") {
      error.textContent = "تعذّر الاستعلام عن التغطية دلوقتي. جرّب إرسال السؤال تاني.";
      if (reply.data.choices && messages.lastElementChild) appendChoices(messages.lastElementChild, reply.data.choices);
      return;
    }
    appendMessage("member", displayMessage);
    const response = appendMessage("demo", reply.data.answer);
    if (reply.data.choices) appendChoices(response, reply.data.choices);
    question.value = "";
  }, failure, chatTimeoutMs);
}

function requestLogout(currentSession, success = "تم تسجيل الخروج.") {
  if (!logoutRetry) {
    clearSession();
    if (coreMode) {
      const retryMs = Math.max(0, Math.min(logoutRetryWindowMs, currentSession.expiresAt - Date.now()));
      logoutRetry = { token: currentSession.token, expiresAt: Date.now() + retryMs };
      logoutRetryTimer = setTimeout(() => {
        clearLogoutRetry();
        updateControls();
        if (!pending && document.activeElement === document.body) member.focus();
      }, retryMs);
    }
  }
  void runRequest("جاري تسجيل الخروج…", async (signal) => {
    const reply = await post("/v1/member-auth/logout", {}, signal, currentSession.token);
    if (signal.aborted) return;
    if (coreMode && reply.status === 401 && reply.data.error === "VERIFICATION_REQUIRED") {
      clearLogoutRetry();
      return expired;
    }
    if (reply.status !== 200 || reply.data.sessionRevoked !== true) throw new Error();
    clearLogoutRetry();
    return success;
  }, "اتمسحت الجلسة من الصفحة. تعذّر تأكيد تسجيل الخروج من الخادم.", logoutTimeoutMs);
}

logout.addEventListener("click", () => {
  if (pending) return;
  if (logoutRetry && Date.now() >= logoutRetry.expiresAt) {
    clearLogoutRetry();
    updateControls();
    member.focus();
    return;
  }
  if (logoutRetry) requestLogout(logoutRetry);
  else if (hasActiveSession()) requestLogout(session);
});

window.addEventListener("pagehide", clearSession);
updateControls();
