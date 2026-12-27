// Renders data/trends.json. All text from the APIs is inserted with
// textContent, and only http/https links are allowed.

const HOUR_MS = 60 * 60 * 1000;
const STALE_AFTER_MS = 6 * HOUR_MS;
const WIKIPEDIA_STALE_AFTER_MS = 48 * HOUR_MS;

let trends = null;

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

function createMeta(text) {
  const meta = document.createElement("span");
  meta.className = "meta";
  meta.textContent = text;
  return meta;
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

function renderMultiCountry() {
  const list = document.getElementById("multi-country-list");
  const emptyMessage = document.getElementById("multi-country-empty");
  list.replaceChildren();

  // Map of normalized title -> { title, countries }
  const byTitle = new Map();
  const googleTrends = trends.googleTrends || {};

  for (const country of Object.keys(googleTrends)) {
    const items = googleTrends[country].items || [];
    for (const item of items) {
      const key = String(item.title).trim().toLowerCase();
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

  for (const entry of shared) {
    const listItem = document.createElement("li");
    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = entry.title;
    listItem.append(title, createMeta(entry.countries.join(", ")));
    list.append(listItem);
  }

  emptyMessage.hidden = shared.length > 0;
}

function renderGoogle() {
  const country = document.getElementById("country-select").value;
  const list = document.getElementById("google-list");
  list.replaceChildren();

  const data = (trends.googleTrends || {})[country];
  if (!data) {
    showUpdated("google-updated", null);
    return;
  }
  showUpdated("google-updated", data.fetchedAt, STALE_AFTER_MS);

  for (const item of data.items) {
    const listItem = document.createElement("li");
    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = item.title;
    listItem.append(title);

    if (item.traffic) {
      listItem.append(createMeta(`${item.traffic} searches`));
    }
    if (item.newsTitle) {
      const news = createLinkOrText(item.newsTitle, item.newsUrl, "meta");
      listItem.append(news);
    }
    list.append(listItem);
  }
}

function renderWikipedia() {
  const language = document.getElementById("language-select").value;
  const list = document.getElementById("wikipedia-list");
  list.replaceChildren();

  const data = (trends.wikipedia || {})[language];
  if (!data) {
    showUpdated("wikipedia-updated", null);
    return;
  }
  showUpdated("wikipedia-updated", data.fetchedAt, WIKIPEDIA_STALE_AFTER_MS, `views on ${data.date}`);

  for (const item of data.items) {
    const listItem = document.createElement("li");
    listItem.append(
      createLinkOrText(item.title, item.url, "item-title"),
      createMeta(`${Number(item.views).toLocaleString()} views`)
    );
    list.append(listItem);
  }
}

function renderHackerNews() {
  const list = document.getElementById("hacker-news-list");
  list.replaceChildren();

  const data = trends.hackerNews;
  if (!data) {
    showUpdated("hacker-news-updated", null);
    return;
  }
  showUpdated("hacker-news-updated", data.fetchedAt, STALE_AFTER_MS);

  for (const item of data.items) {
    const listItem = document.createElement("li");
    const meta = createLinkOrText(
      `${item.points} points · ${item.comments} comments`,
      item.discussionUrl,
      "meta"
    );
    listItem.append(createLinkOrText(item.title, item.url, "item-title"), meta);
    list.append(listItem);
  }
}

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

  renderMultiCountry();
  renderGoogle();
  renderWikipedia();
  renderHackerNews();

  document.getElementById("country-select").addEventListener("change", renderGoogle);
  document.getElementById("language-select").addEventListener("change", renderWikipedia);
}

start();
