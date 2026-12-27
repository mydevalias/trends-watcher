// Renders data/trends.json. All text from the APIs is inserted with
// textContent, and only http/https links are allowed.

const HOUR_MS = 60 * 60 * 1000;
const STALE_AFTER_MS = 6 * HOUR_MS;
const WIKIPEDIA_STALE_AFTER_MS = 48 * HOUR_MS;

const COUNTRY_NAMES = {
  US: "United States",
  GB: "United Kingdom",
  DE: "Germany",
  FR: "France",
  IN: "India",
  BR: "Brazil",
  JP: "Japan",
  RO: "Romania",
};

const NEWS_EDITION_NAMES = {
  US: "United States",
  WORLD: "World",
};

const LANGUAGE_NAMES = {
  en: "English",
  de: "German",
  fr: "French",
  es: "Spanish",
  ja: "Japanese",
  ro: "Romanian",
};

let trends = null;

// ---------- Helpers ----------

function safeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.href;
    }
  } catch (error) {
    // Not a valid absolute URL: treat it as no link.
  }
  return null;
}

// Returns a link if the URL is safe, otherwise a plain span with the same text.
function createLinkOrText(text, url, className) {
  const href = safeUrl(url);
  let element;
  if (href) {
    element = document.createElement("a");
    element.href = href;
    element.rel = "noopener noreferrer";
    element.target = "_blank";
  } else {
    element = document.createElement("span");
  }
  element.className = className;
  element.textContent = text;
  return element;
}

// Fills an <ol> with rows. Each row is { title, url, details },
// where details is a list of { text, url } shown under the title (url is optional).
function renderRows(listId, rows) {
  const list = document.getElementById(listId);
  list.replaceChildren();

  for (const row of rows) {
    const listItem = document.createElement("li");
    listItem.append(createLinkOrText(row.title, row.url, "item-title"));
    for (const detail of row.details) {
      if (detail.text) {
        listItem.append(createLinkOrText(detail.text, detail.url, "meta"));
      }
    }
    list.append(listItem);
  }
}

function formatAge(milliseconds) {
  const minutes = Math.round(milliseconds / 60000);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `${hours} h ago`;
  }
  return `${Math.round(hours / 24)} days ago`;
}

function showUpdated(elementId, fetchedAt, staleAfterMs, extraText) {
  const element = document.getElementById(elementId);
  element.replaceChildren();

  const fetchedTime = new Date(fetchedAt);
  if (!fetchedAt || Number.isNaN(fetchedTime.getTime())) {
    element.textContent = "No data yet.";
    return;
  }

  const age = Date.now() - fetchedTime.getTime();
  let text = `Updated ${fetchedTime.toLocaleString()} (${formatAge(age)})`;
  if (extraText) {
    text += ` · ${extraText}`;
  }
  element.textContent = text;

  if (age > staleAfterMs) {
    const badge = document.createElement("span");
    badge.className = "stale-badge";
    badge.textContent = "Outdated";
    element.append(badge);
  }
}

// Shows a list (or "No data yet") for a { fetchedAt, items } object.
function renderList(listId, updatedId, data, staleAfterMs, toRow, extraText) {
  if (!data || !Array.isArray(data.items)) {
    showUpdated(updatedId, null);
    renderRows(listId, []);
    return;
  }
  showUpdated(updatedId, data.fetchedAt, staleAfterMs, extraText);
  renderRows(listId, data.items.map(toRow));
}

// Fills a <select> with the keys that exist in the data.
// The selector is hidden when there is only one choice.
function fillSelect(selectId, labelId, keys, names) {
  const select = document.getElementById(selectId);
  select.replaceChildren();
  for (const key of keys) {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = names[key] || key;
    select.append(option);
  }
  document.getElementById(labelId).hidden = keys.length < 2;
}

function formatNumber(value) {
  return Number(value).toLocaleString();
}

// ---------- Sections ----------

function renderMultiCountry() {
  const googleTrends = trends.googleTrends || {};
  const countries = Object.keys(googleTrends);
  document.getElementById("multi-country").hidden = countries.length < 2;
  if (countries.length < 2) {
    return;
  }

  // Map of normalized title -> { title, countries }
  const byTitle = new Map();
  for (const country of countries) {
    const items = googleTrends[country]?.items || [];
    for (const item of items) {
      const key = normalizeTitle(item.title);
      if (!byTitle.has(key)) {
        byTitle.set(key, { title: item.title, countries: [] });
      }
      const entry = byTitle.get(key);
      if (!entry.countries.includes(country)) {
        entry.countries.push(country);
      }
    }
  }

  const shared = [];
  for (const entry of byTitle.values()) {
    if (entry.countries.length >= 2) {
      shared.push(entry);
    }
  }
  shared.sort((a, b) => b.countries.length - a.countries.length);

  renderRows(
    "multi-country-list",
    shared.map((entry) => ({ title: entry.title, details: [{ text: entry.countries.join(", ") }] }))
  );
  document.getElementById("multi-country-empty").hidden = shared.length > 0;
}

// Counts how often each Google Trends title appeared in the saved snapshots.
function renderHistory() {
  const history = Array.isArray(trends.history) ? trends.history : [];
  const summary = document.getElementById("history-summary");

  if (history.length === 0) {
    summary.textContent = "No history yet.";
    renderRows("history-list", []);
    return;
  }

  // Map of normalized title -> { title, updatesSeen, countries }
  const byTitle = new Map();
  for (const snapshot of history) {
    const seenInThisSnapshot = new Set();
    for (const key of Object.keys(snapshot.titles)) {
      if (!key.startsWith("googleTrends:")) {
        continue;
      }
      const country = key.slice("googleTrends:".length);
      for (const title of snapshot.titles[key]) {
        const key = normalizeTitle(title);
        if (!byTitle.has(key)) {
          byTitle.set(key, { title: title, updatesSeen: 0, countries: [] });
        }
        const entry = byTitle.get(key);
        if (!seenInThisSnapshot.has(key)) {
          entry.updatesSeen++;
          seenInThisSnapshot.add(key);
        }
        if (!entry.countries.includes(country)) {
          entry.countries.push(country);
        }
      }
    }
  }

  const entries = Array.from(byTitle.values());
  entries.sort((a, b) => b.updatesSeen - a.updatesSeen || b.countries.length - a.countries.length);

  const firstTime = new Date(history[0].time).toLocaleString();
  const lastTime = new Date(history[history.length - 1].time).toLocaleString();
  summary.textContent = `${history.length} updates from ${firstTime} to ${lastTime}, most persistent first.`;

  renderRows(
    "history-list",
    entries.slice(0, 20).map((entry) => ({
      title: entry.title,
      details: [{ text: `in ${entry.updatesSeen} of ${history.length} updates · ${entry.countries.join(", ")}` }],
    }))
  );
}

function normalizeTitle(title) {
  return String(title).trim().toLowerCase();
}

// The lists checked for new items. Each has the key used in the history
// snapshots, a label, and the current list from data/trends.json.
function getListsForNewItems() {
  const lists = [];
  for (const country of Object.keys(trends.googleTrends || {})) {
    lists.push({
      key: `googleTrends:${country}`,
      label: `Google Trends ${country}`,
      data: trends.googleTrends[country],
      getUrl: (item) => item.newsUrl,
    });
  }
  for (const edition of Object.keys(trends.googleNews || {})) {
    lists.push({
      key: `googleNews:${edition}`,
      label: `Google News ${NEWS_EDITION_NAMES[edition] || edition}`,
      data: trends.googleNews[edition],
      getUrl: (item) => item.url,
    });
  }
  lists.push({ key: "hackerNews", label: "Hacker News", data: trends.hackerNews, getUrl: (item) => item.url });
  lists.push({ key: "github", label: "GitHub", data: trends.github, getUrl: (item) => item.url });
  lists.push({ key: "bluesky", label: "Bluesky", data: trends.bluesky, getUrl: (item) => item.url });
  lists.push({ key: "mastodon", label: "Mastodon", data: trends.mastodon, getUrl: (item) => item.url });
  lists.push({ key: "coingecko", label: "CoinGecko", data: trends.coingecko, getUrl: (item) => item.url });
  lists.push({ key: "appleApps", label: "App Store", data: trends.appleApps, getUrl: (item) => item.url });
  lists.push({ key: "aiNews", label: "Google News AI", data: trends.aiNews, getUrl: (item) => item.url });
  lists.push({ key: "aiHackerNews", label: "Hacker News AI", data: trends.aiHackerNews, getUrl: (item) => item.url });
  lists.push({
    key: "huggingFaceModels",
    label: "Hugging Face models",
    data: trends.huggingFaceModels,
    getUrl: (item) => item.url,
  });
  lists.push({
    key: "huggingFacePapers",
    label: "Hugging Face papers",
    data: trends.huggingFacePapers,
    getUrl: (item) => item.url,
  });
  return lists;
}

// Shows items from the latest update that were not in any earlier update
// in the history (last 6 hours).
function renderJustAppeared() {
  const history = Array.isArray(trends.history) ? trends.history : [];
  const summary = document.getElementById("just-appeared-summary");

  if (history.length < 2) {
    summary.textContent = "Needs at least two updates to compare.";
    renderRows("just-appeared-list", []);
    return;
  }

  const latest = history[history.length - 1];
  const earlier = history.slice(0, -1);
  const rows = [];

  for (const list of getListsForNewItems()) {
    // Skip lists that failed in the latest update: their data is not new.
    if (!latest.titles[list.key] || !list.data || !Array.isArray(list.data.items)) {
      continue;
    }

    const earlierTitles = new Set();
    let listWasSeenBefore = false;
    for (const snapshot of earlier) {
      const titles = snapshot.titles[list.key];
      if (!titles) {
        continue;
      }
      listWasSeenBefore = true;
      for (const title of titles) {
        earlierTitles.add(normalizeTitle(title));
      }
    }
    // Without an earlier update of this list, everything would look new.
    if (!listWasSeenBefore) {
      continue;
    }

    for (const item of list.data.items) {
      if (!earlierTitles.has(normalizeTitle(item.title))) {
        rows.push({ title: item.title, url: list.getUrl(item), details: [{ text: list.label }] });
      }
    }
  }

  const latestTime = new Date(latest.time).toLocaleString();
  const firstTime = new Date(earlier[0].time).toLocaleString();
  if (rows.length === 0) {
    summary.textContent = `Nothing new in the update at ${latestTime}.`;
  } else {
    summary.textContent = `${rows.length} items in the update at ${latestTime} that were not seen since ${firstTime}.`;
  }
  renderRows("just-appeared-list", rows);
}

function renderGoogle() {
  const country = document.getElementById("country-select").value;
  const data = (trends.googleTrends || {})[country];
  renderList("google-list", "google-updated", data, STALE_AFTER_MS, (item) => ({
    title: item.title,
    details: [
      { text: item.traffic ? `${item.traffic} searches` : "" },
      { text: item.newsTitle, url: item.newsUrl },
    ],
  }));
}

function newsRow(item) {
  return { title: item.title, url: item.url, details: [{ text: item.source }] };
}

function hackerNewsRow(item) {
  return {
    title: item.title,
    url: item.url,
    details: [{ text: `${item.points} points · ${item.comments} comments`, url: item.discussionUrl }],
  };
}

function renderNews() {
  const edition = document.getElementById("news-select").value;
  const data = (trends.googleNews || {})[edition];
  renderList("news-list", "news-updated", data, STALE_AFTER_MS, newsRow);
}

function renderWikipedia() {
  const language = document.getElementById("language-select").value;
  const data = (trends.wikipedia || {})[language];
  const extraText = data ? `views on ${data.date}` : "";
  renderList(
    "wikipedia-list",
    "wikipedia-updated",
    data,
    WIKIPEDIA_STALE_AFTER_MS,
    (item) => ({
      title: item.title,
      url: item.url,
      details: [{ text: `${formatNumber(item.views)} views` }],
    }),
    extraText
  );
}

function renderHackerNews() {
  renderList("hacker-news-list", "hacker-news-updated", trends.hackerNews, STALE_AFTER_MS, hackerNewsRow);
}

function renderGitHub() {
  renderList("github-list", "github-updated", trends.github, STALE_AFTER_MS, (item) => {
    let stats = `★ ${formatNumber(item.stars)}`;
    if (item.language) {
      stats += ` · ${item.language}`;
    }
    return {
      title: item.title,
      url: item.url,
      details: [{ text: item.description }, { text: stats }],
    };
  });
}

function renderBluesky() {
  renderList("bluesky-list", "bluesky-updated", trends.bluesky, STALE_AFTER_MS, (item) => ({
    title: item.title,
    url: item.url,
    details: [{ text: item.description }],
  }));
}

function renderMastodon() {
  renderList("mastodon-list", "mastodon-updated", trends.mastodon, STALE_AFTER_MS, (item) => ({
    title: item.title,
    url: item.url,
    details: [{ text: `${formatNumber(item.uses)} posts by ${formatNumber(item.accounts)} accounts today` }],
  }));
}

function renderCoinGecko() {
  renderList("coingecko-list", "coingecko-updated", trends.coingecko, STALE_AFTER_MS, (item) => {
    const parts = [];
    if (item.rank) {
      parts.push(`market cap #${item.rank}`);
    }
    if (item.priceUsd !== null) {
      parts.push(`$${Number(item.priceUsd).toPrecision(4)}`);
    }
    if (item.change24h !== null) {
      const sign = item.change24h > 0 ? "+" : "";
      parts.push(`${sign}${Number(item.change24h).toFixed(1)}% 24h`);
    }
    return { title: item.title, url: item.url, details: [{ text: parts.join(" · ") }] };
  });
}

function renderApple() {
  renderList("apple-list", "apple-updated", trends.appleApps, STALE_AFTER_MS, (item) => ({
    title: item.title,
    url: item.url,
    details: [{ text: item.developer }],
  }));
}

// ---------- AI ----------

// "AI" must be upper case, so words like "ai" in other languages do not match.
const AI_UPPER_CASE_PATTERN = /\bAI\b/;
const AI_WORDS_PATTERN =
  /\b(A\.I\.|artificial intelligence|machine learning|LLMs?|GPT[-\w.]*|ChatGPT|OpenAI|Anthropic|Claude|Gemini|Copilot|DeepSeek|Mistral|Llama|Qwen|Grok|chatbots?)\b/i;

function mentionsAi(text) {
  return AI_UPPER_CASE_PATTERN.test(text) || AI_WORDS_PATTERN.test(text);
}

// Items from the non-AI lists whose title (or description) mentions AI.
function findAiMentions() {
  const sources = [];
  for (const country of Object.keys(trends.googleTrends || {})) {
    sources.push({
      label: `Google Trends ${country}`,
      data: trends.googleTrends[country],
      getText: (item) => `${item.title} ${item.newsTitle}`,
      getUrl: (item) => item.newsUrl,
    });
  }
  for (const edition of Object.keys(trends.googleNews || {})) {
    sources.push({
      label: `Google News ${NEWS_EDITION_NAMES[edition] || edition}`,
      data: trends.googleNews[edition],
      getText: (item) => item.title,
      getUrl: (item) => item.url,
    });
  }
  for (const language of Object.keys(trends.wikipedia || {})) {
    sources.push({
      label: `Wikipedia ${language}`,
      data: trends.wikipedia[language],
      getText: (item) => item.title,
      getUrl: (item) => item.url,
    });
  }
  sources.push({ label: "Hacker News", data: trends.hackerNews, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({
    label: "GitHub",
    data: trends.github,
    getText: (item) => `${item.title} ${item.description}`,
    getUrl: (item) => item.url,
  });
  sources.push({
    label: "Bluesky",
    data: trends.bluesky,
    getText: (item) => `${item.title} ${item.description}`,
    getUrl: (item) => item.url,
  });
  sources.push({ label: "Mastodon", data: trends.mastodon, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({ label: "App Store", data: trends.appleApps, getText: (item) => item.title, getUrl: (item) => item.url });

  const rows = [];
  const seenTitles = new Set();
  for (const source of sources) {
    if (!source.data || !Array.isArray(source.data.items)) {
      continue;
    }
    for (const item of source.data.items) {
      const key = normalizeTitle(item.title);
      if (seenTitles.has(key) || !mentionsAi(source.getText(item))) {
        continue;
      }
      seenTitles.add(key);
      rows.push({ title: item.title, url: source.getUrl(item), details: [{ text: source.label }] });
    }
  }
  return rows;
}

function huggingFaceModelRow(item) {
  const parts = [];
  if (item.task) {
    parts.push(item.task);
  }
  parts.push(`${formatNumber(item.likes)} likes`);
  parts.push(`${formatNumber(item.downloads)} downloads`);
  return { title: item.title, url: item.url, details: [{ text: parts.join(" · ") }] };
}

function huggingFacePaperRow(item) {
  return {
    title: item.title,
    url: item.url,
    details: [{ text: `${formatNumber(item.upvotes)} upvotes · ${formatNumber(item.comments)} comments` }],
  };
}

// The choices in the AI selector. "mentions" has no fetchedAt of its own:
// it is computed from the other lists.
const AI_SOURCES = {
  aiNews: { label: "Google News", rowFor: newsRow },
  aiHackerNews: { label: "Hacker News", rowFor: hackerNewsRow },
  huggingFaceModels: { label: "Hugging Face models", rowFor: huggingFaceModelRow },
  huggingFacePapers: { label: "Hugging Face papers", rowFor: huggingFacePaperRow },
};

function fillAiSelect() {
  const select = document.getElementById("ai-select");
  const choices = [["all", "All sources"], ["mentions", "Mentioned in other lists"]];
  for (const key of Object.keys(AI_SOURCES)) {
    choices.push([key, AI_SOURCES[key].label]);
  }
  for (const [value, label] of choices) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
}

function renderAi() {
  const choice = document.getElementById("ai-select").value;
  const updated = document.getElementById("ai-updated");

  if (choice === "mentions") {
    updated.textContent = "Keyword match on the other lists on this page; may include false positives.";
    renderRows("ai-list", findAiMentions());
    return;
  }

  if (choice === "all") {
    // Top 5 from each source, labeled, then the mentions.
    const rows = [];
    for (const key of Object.keys(AI_SOURCES)) {
      const data = trends[key];
      if (!data || !Array.isArray(data.items)) {
        continue;
      }
      for (const item of data.items.slice(0, 5)) {
        const row = AI_SOURCES[key].rowFor(item);
        row.details.push({ text: AI_SOURCES[key].label });
        rows.push(row);
      }
    }
    for (const row of findAiMentions().slice(0, 10)) {
      rows.push(row);
    }
    updated.textContent = "Top 5 from each AI source, then mentions in the other lists.";
    renderRows("ai-list", rows);
    return;
  }

  renderList("ai-list", "ai-updated", trends[choice], STALE_AFTER_MS, AI_SOURCES[choice].rowFor);
}

// ---------- Start ----------

async function start() {
  try {
    const response = await fetch("data/trends.json", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    trends = await response.json();
  } catch (error) {
    const errorElement = document.getElementById("load-error");
    errorElement.textContent = `Could not load data/trends.json: ${error.message}`;
    errorElement.hidden = false;
    return;
  }

  fillSelect("country-select", "country-label", Object.keys(trends.googleTrends || {}), COUNTRY_NAMES);
  fillSelect("news-select", "news-label", Object.keys(trends.googleNews || {}), NEWS_EDITION_NAMES);
  fillSelect("language-select", "language-label", Object.keys(trends.wikipedia || {}), LANGUAGE_NAMES);

  fillAiSelect();

  renderMultiCountry();
  renderJustAppeared();
  renderAi();
  renderHistory();
  renderGoogle();
  renderNews();
  renderWikipedia();
  renderHackerNews();
  renderGitHub();
  renderBluesky();
  renderMastodon();
  renderCoinGecko();
  renderApple();

  document.getElementById("country-select").addEventListener("change", renderGoogle);
  document.getElementById("news-select").addEventListener("change", renderNews);
  document.getElementById("language-select").addEventListener("change", renderWikipedia);
  document.getElementById("ai-select").addEventListener("change", renderAi);
}

start();
