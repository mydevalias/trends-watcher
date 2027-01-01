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
  BUSINESS: "Business",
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

// From tags.json: { fallback, tags }. Stays null if tags.json could not be loaded.
let tagConfig = null;
// The topic chosen in the topic filter, or "" for all topics.
let selectedTopic = "";

// Each list shows this many rows at first; a button under it shows the rest.
const ROWS_BEFORE_SHOW_MORE = 10;
// Ids of the lists the visitor expanded. Kept when lists are drawn again (topic or source changes).
const expandedLists = new Set();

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

function findTag(tagId) {
  if (!tagConfig) {
    return null;
  }
  for (const tag of tagConfig.tags) {
    if (tag.id === tagId) {
      return tag;
    }
  }
  if (tagConfig.fallback.id === tagId) {
    return tagConfig.fallback;
  }
  return null;
}

function createTagChip(tagId) {
  const tag = findTag(tagId);
  if (!tag) {
    return null;
  }
  const chip = document.createElement("span");
  chip.className = "tag-chip";
  chip.textContent = tag.label;
  // Setting a style property (not HTML) is safe: an invalid color is ignored.
  chip.style.backgroundColor = tag.color;
  return chip;
}

// Fills an <ol> with rows. Each row is { title, url, tag, details },
// where details is a list of { text, url } shown under the title (url is optional).
// When a topic is selected, only rows with that tag are shown.
// Only the first ROWS_BEFORE_SHOW_MORE rows are shown until the list is expanded.
function renderRows(listId, rows) {
  const list = document.getElementById(listId);
  list.replaceChildren();

  let shownRows = rows;
  if (selectedTopic !== "") {
    shownRows = rows.filter((row) => row.tag === selectedTopic);
  }
  if (shownRows.length === 0 && rows.length > 0) {
    const emptyItem = document.createElement("li");
    emptyItem.className = "empty";
    emptyItem.textContent = "Nothing for this topic.";
    list.append(emptyItem);
    updateShowMoreButton(list, listId, rows, 0);
    return;
  }

  let visibleRows = shownRows;
  if (!expandedLists.has(listId)) {
    visibleRows = shownRows.slice(0, ROWS_BEFORE_SHOW_MORE);
  }
  updateShowMoreButton(list, listId, rows, shownRows.length - ROWS_BEFORE_SHOW_MORE);

  for (const row of visibleRows) {
    const listItem = document.createElement("li");
    listItem.append(createLinkOrText(row.title, row.url, "item-title"));
    if (row.newTopic) {
      const newBadge = document.createElement("span");
      newBadge.className = "new-badge";
      newBadge.textContent = "New";
      newBadge.title = "Nothing similar was seen in the last 6 hours";
      listItem.append(newBadge);
    }
    const chip = createTagChip(row.tag);
    if (chip) {
      listItem.append(chip);
    }
    for (const detail of row.details) {
      if (detail.text) {
        listItem.append(createLinkOrText(detail.text, detail.url, "meta"));
      }
    }
    list.append(listItem);
  }
}

// The button after a list that shows or hides the rows beyond the first ROWS_BEFORE_SHOW_MORE.
// hiddenCount is how many rows there are beyond those; with none, the button is hidden.
function updateShowMoreButton(list, listId, rows, hiddenCount) {
  const buttonId = `${listId}-more`;
  let button = document.getElementById(buttonId);
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.id = buttonId;
    button.className = "show-more";
    list.after(button);
  }

  button.hidden = hiddenCount <= 0;
  if (expandedLists.has(listId)) {
    button.textContent = "Show less ▴";
  } else {
    button.textContent = `Show ${hiddenCount} more ▾`;
  }
  button.onclick = () => {
    if (expandedLists.has(listId)) {
      expandedLists.delete(listId);
    } else {
      expandedLists.add(listId);
    }
    renderRows(listId, rows);
  };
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
  const rows = data.items.map((item) => {
    const row = toRow(item);
    row.tag = item.tag;
    row.newTopic = item.newTopic === true;
    return row;
  });
  renderRows(listId, rows);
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

// Large amounts in a short form, e.g. 2,637,117,184 -> "2.6B".
function formatCompact(value) {
  return Number(value).toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
}

// A change in percent with its sign, e.g. "+24.2%" or "-8.0%".
function formatChange(percent) {
  const sign = percent > 0 ? "+" : "";
  return `${sign}${Number(percent).toFixed(1)}%`;
}

// A probability from 0 to 1 as a whole percentage. Values that would round to
// 0% or 100% are shown as "<1%" and ">99%", because the market is not certain.
function formatProbability(probability) {
  const percent = probability * 100;
  if (percent < 1) {
    return "<1%";
  }
  if (percent > 99) {
    return ">99%";
  }
  return `${Math.round(percent)}%`;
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
        byTitle.set(key, { title: item.title, tag: item.tag, countries: [] });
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
    shared.map((entry) => ({ title: entry.title, tag: entry.tag, details: [{ text: entry.countries.join(", ") }] }))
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

  // History keeps only titles; take tags from the current Google Trends lists.
  const tagByTitle = new Map();
  for (const country of Object.keys(trends.googleTrends || {})) {
    for (const item of trends.googleTrends[country]?.items || []) {
      tagByTitle.set(normalizeTitle(item.title), item.tag);
    }
  }

  const firstTime = new Date(history[0].time).toLocaleString();
  const lastTime = new Date(history[history.length - 1].time).toLocaleString();
  summary.textContent = `${history.length} updates from ${firstTime} to ${lastTime}, most persistent first.`;

  renderRows(
    "history-list",
    entries.slice(0, 20).map((entry) => ({
      title: entry.title,
      tag: tagByTitle.get(normalizeTitle(entry.title)),
      details: [{ text: `in ${entry.updatesSeen} of ${history.length} updates · ${entry.countries.join(", ")}` }],
    }))
  );
}

function normalizeTitle(title) {
  return String(title).trim().toLowerCase();
}

// Stories that the analysis step found in 2 or more different sources.
// Fills one "In multiple places" section: its summary line and its list.
function showStories(summaryId, listId, stories, analyzedAt) {
  const storyWord = stories.length === 1 ? "story" : "stories";
  document.getElementById(summaryId).textContent =
    `${stories.length} ${storyWord} found in 2 or more sources, most sources first · ` +
    `analyzed ${analyzedAt.toLocaleString()} (${formatAge(Date.now() - analyzedAt.getTime())})`;

  const rows = stories.map((story) => {
    const details = [{ text: `${story.families.length} sources: ${story.families.join(" · ")}` }];
    for (const item of story.items) {
      details.push({ text: `${item.source}: ${item.title}`, url: item.url });
    }
    return { title: story.title, tag: story.tag, newTopic: story.newTopic === true, details: details };
  });
  renderRows(listId, rows);
}

// The analysis marks each story as technology or not; each kind has its own section.
function renderStories() {
  const analysis = trends.analysis;
  if (!analysis || !Array.isArray(analysis.stories)) {
    document.getElementById("stories-summary").textContent = "No analysis yet.";
    document.getElementById("tech-stories-summary").textContent = "No analysis yet.";
    renderRows("stories-list", []);
    renderRows("tech-stories-list", []);
    return;
  }

  const analyzedAt = new Date(analysis.analyzedAt);
  const generalStories = analysis.stories.filter((story) => story.technology !== true);
  const techStories = analysis.stories.filter((story) => story.technology === true);
  showStories("stories-summary", "stories-list", generalStories, analyzedAt);
  showStories("tech-stories-summary", "tech-stories-list", techStories, analyzedAt);
}

function fillTopicSelect() {
  const select = document.getElementById("topic-select");
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "All topics";
  select.append(allOption);

  const tags = [...tagConfig.tags, tagConfig.fallback];
  for (const tag of tags) {
    const option = document.createElement("option");
    option.value = tag.id;
    option.textContent = tag.label;
    select.append(option);
  }
  document.getElementById("topic-label").hidden = false;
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

function renderShowHackerNews() {
  renderList("show-hn-list", "show-hn-updated", trends.showHackerNews, STALE_AFTER_MS, hackerNewsRow);
}

function renderLobsters() {
  renderList("lobsters-list", "lobsters-updated", trends.lobsters, STALE_AFTER_MS, (item) => ({
    title: item.title,
    url: item.url,
    details: [
      { text: `${item.points} points · ${item.comments} comments`, url: item.discussionUrl },
      { text: item.tags.join(", ") },
    ],
  }));
}

function renderTechmeme() {
  renderList("techmeme-list", "techmeme-updated", trends.techmeme, STALE_AFTER_MS, newsRow);
}

function renderGitHubTrending() {
  renderList("github-trending-list", "github-trending-updated", trends.githubTrending, STALE_AFTER_MS, (item) => {
    let stats = `★ ${formatNumber(item.stars)} · +${formatNumber(item.starsToday)} today`;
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

function renderCisa() {
  renderList("cisa-list", "cisa-updated", trends.cisaVulnerabilities, STALE_AFTER_MS, (item) => ({
    title: item.title,
    url: item.url,
    details: [{ text: `${item.cveId} · added to the catalog ${item.dateAdded}` }],
  }));
}

function renderDevTo() {
  renderList("dev-to-list", "dev-to-updated", trends.devTo, STALE_AFTER_MS, (item) => {
    let stats = `${formatNumber(item.reactions)} reactions · ${formatNumber(item.comments)} comments`;
    if (item.author) {
      stats += ` · by ${item.author}`;
    }
    return { title: item.title, url: item.url, details: [{ text: stats }, { text: item.tags.join(", ") }] };
  });
}

// ---------- Markets ----------

function renderPolymarket() {
  renderList("polymarket-list", "polymarket-updated", trends.polymarket, STALE_AFTER_MS, (item) => {
    const details = [];
    const market = item.leadingMarket;
    if (market) {
      let odds = `${market.outcome} ${formatProbability(market.probability)}`;
      // Single-question events use the event title as the label; do not repeat it.
      if (market.label && market.label !== item.title) {
        odds = `${market.label}: ${odds}`;
      }
      details.push({ text: odds });
    }
    details.push({ text: `$${formatCompact(item.volume24h)} traded in the last 24 h` });
    return { title: item.title, url: item.url, details: details };
  });
}

function renderRedditStocks() {
  renderList("reddit-stocks-list", "reddit-stocks-updated", trends.redditStocks, STALE_AFTER_MS, (item) => {
    let mentions = `${formatNumber(item.mentions)} mentions`;
    if (item.mentionsDayBefore !== null) {
      mentions += ` (${formatNumber(item.mentionsDayBefore)} the day before)`;
    }
    return {
      title: item.title,
      url: item.url,
      details: [{ text: `${mentions} · ${formatNumber(item.upvotes)} upvotes` }],
    };
  });
}

function stockRow(item) {
  const parts = [];
  if (item.changePercent !== null) {
    parts.push(formatChange(item.changePercent));
  }
  if (item.price !== null) {
    parts.push(`$${Number(item.price).toFixed(2)}`);
  }
  if (item.volume !== null) {
    parts.push(`volume ${formatCompact(item.volume)}`);
  }
  if (item.marketCap !== null) {
    parts.push(`market cap $${formatCompact(item.marketCap)}`);
  }
  return { title: item.title, url: item.url, details: [{ text: parts.join(" · ") }] };
}

function renderStocks() {
  renderList("stock-gainers-list", "stock-gainers-updated", trends.stockGainers, STALE_AFTER_MS, stockRow);
  renderList("stock-losers-list", "stock-losers-updated", trends.stockLosers, STALE_AFTER_MS, stockRow);
}

function renderBusinessNews() {
  renderList("cnbc-list", "cnbc-updated", trends.cnbc, STALE_AFTER_MS, newsRow);
  renderList("marketwatch-list", "marketwatch-updated", trends.marketWatch, STALE_AFTER_MS, newsRow);
}

function renderSecFilings() {
  renderList("sec-list", "sec-updated", trends.secFilings, STALE_AFTER_MS, (item) => {
    const filedAt = new Date(item.filedAt);
    const filedText = Number.isNaN(filedAt.getTime()) ? "" : ` · filed ${filedAt.toLocaleString()}`;
    return {
      title: item.title,
      url: item.url,
      details: [{ text: `${item.form}${filedText}` }, { text: item.events.join(" · ") }],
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
  sources.push({ label: "Show HN", data: trends.showHackerNews, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({ label: "Techmeme", data: trends.techmeme, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({ label: "Lobsters", data: trends.lobsters, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({ label: "dev.to", data: trends.devTo, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({ label: "CNBC", data: trends.cnbc, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({ label: "MarketWatch", data: trends.marketWatch, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({ label: "Polymarket", data: trends.polymarket, getText: (item) => item.title, getUrl: (item) => item.url });
  sources.push({
    label: "GitHub Trending",
    data: trends.githubTrending,
    getText: (item) => `${item.title} ${item.description}`,
    getUrl: (item) => item.url,
  });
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
      rows.push({
        title: item.title,
        url: source.getUrl(item),
        tag: item.tag,
        newTopic: item.newTopic === true,
        details: [{ text: source.label }],
      });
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

function huggingFaceSpaceRow(item) {
  const parts = [];
  if (item.sdk) {
    parts.push(item.sdk);
  }
  parts.push(`${formatNumber(item.likes)} likes`);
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
  huggingFaceSpaces: { label: "Hugging Face Spaces", rowFor: huggingFaceSpaceRow },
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
        row.tag = item.tag;
        row.newTopic = item.newTopic === true;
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

  // The page still works without tags.json: it just shows no tags and no topic filter.
  try {
    const response = await fetch("tags.json", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    tagConfig = await response.json();
    fillTopicSelect();
  } catch (error) {
    console.error(`Could not load tags.json, showing no tags: ${error.message}`);
  }

  fillSelect("country-select", "country-label", Object.keys(trends.googleTrends || {}), COUNTRY_NAMES);
  fillSelect("news-select", "news-label", Object.keys(trends.googleNews || {}), NEWS_EDITION_NAMES);
  fillSelect("language-select", "language-label", Object.keys(trends.wikipedia || {}), LANGUAGE_NAMES);

  fillAiSelect();
  renderAll();

  document.getElementById("country-select").addEventListener("change", renderGoogle);
  document.getElementById("news-select").addEventListener("change", renderNews);
  document.getElementById("language-select").addEventListener("change", renderWikipedia);
  document.getElementById("ai-select").addEventListener("change", renderAi);
  document.getElementById("topic-select").addEventListener("change", (event) => {
    selectedTopic = event.target.value;
    renderAll();
  });
}

function renderAll() {
  renderMultiCountry();
  renderStories();
  renderAi();
  renderHistory();
  renderGoogle();
  renderNews();
  renderWikipedia();
  renderHackerNews();
  renderShowHackerNews();
  renderTechmeme();
  renderLobsters();
  renderDevTo();
  renderGitHubTrending();
  renderGitHub();
  renderCisa();
  renderPolymarket();
  renderRedditStocks();
  renderStocks();
  renderBusinessNews();
  renderSecFilings();
  renderBluesky();
  renderMastodon();
  renderCoinGecko();
  renderApple();
}

start();
