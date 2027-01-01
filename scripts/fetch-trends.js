// Fetches trending lists from several public sources (no API keys needed)
// and writes them to data/trends.json.
//
// Each list is fetched independently. If one fails, its previous data and
// fetchedAt are kept. The script exits with an error only if every list fails.
//
// The file also keeps a short history (last 6 hours) of Google Trends titles,
// so the page can show what has been trending over several updates.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { XMLParser } from "fast-xml-parser";

const OUTPUT_FILE = new URL("../data/trends.json", import.meta.url);
const MAX_ITEMS = 20;
const TIMEOUT_MS = 15000;
const HISTORY_HOURS = 6;

// Add more country codes here (e.g. "GB", "DE") to show more countries on the page.
const GOOGLE_TRENDS_COUNTRIES = ["US"];

const GOOGLE_NEWS_FEEDS = {
  US: "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en",
  WORLD: "https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en",
  BUSINESS: "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en",
};

// The main page and the special-page namespace have different names in each language.
// To add a language, add its entry here (see README for names that were checked).
const WIKIPEDIA_LANGUAGES = {
  en: { mainPage: "Main_Page", specialPrefix: "Special:" },
};

// Wikimedia asks API clients to identify themselves with a way to contact them.
const repoUrl = process.env.GITHUB_REPOSITORY
  ? `https://github.com/${process.env.GITHUB_REPOSITORY}`
  : "local run";
const USER_AGENT = `trends-watcher/1.0 (static trends page updated by a scheduled GitHub Action; ${repoUrl})`;

async function fetchWithTimeout(url, extraHeaders = {}) {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...extraHeaders },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response;
}

async function fetchText(url, extraHeaders = {}) {
  const response = await fetchWithTimeout(url, extraHeaders);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

async function fetchJson(url, extraHeaders = {}) {
  const response = await fetchWithTimeout(url, extraHeaders);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.json();
}

// Number(null) is 0, so missing values are checked before converting.
function numberOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function requireItems(items, sourceName) {
  if (items.length === 0) {
    throw new Error(`${sourceName} returned no usable items`);
  }
  return items.slice(0, MAX_ITEMS);
}

// ---------- Google Trends and Google News (RSS) ----------

const xmlParser = new XMLParser({
  // Always return these as arrays, even when there is only one.
  isArray: (name) => name === "item" || name === "ht:news_item",
});

function parseRssItems(xml, sourceName) {
  const rawItems = xmlParser.parse(xml)?.rss?.channel?.item;
  if (!Array.isArray(rawItems)) {
    throw new Error(`No <item> elements in ${sourceName}`);
  }
  return rawItems;
}

async function fetchGoogleTrends(country) {
  const sourceName = `Google Trends ${country}`;
  const xml = await fetchText(`https://trends.google.com/trending/rss?geo=${country}`);
  const rawItems = parseRssItems(xml, sourceName);

  const items = [];
  for (const rawItem of rawItems) {
    const title = String(rawItem.title ?? "").trim();
    if (title === "") {
      continue;
    }

    const firstNews = Array.isArray(rawItem["ht:news_item"]) ? rawItem["ht:news_item"][0] : undefined;

    items.push({
      title: title,
      traffic: String(rawItem["ht:approx_traffic"] ?? ""),
      newsTitle: firstNews ? String(firstNews["ht:news_item_title"] ?? "") : "",
      newsUrl: firstNews ? String(firstNews["ht:news_item_url"] ?? "") : "",
    });
  }
  return requireItems(items, sourceName);
}

async function fetchGoogleNews(url, sourceName) {
  const xml = await fetchText(url);
  const rawItems = parseRssItems(xml, sourceName);

  const items = [];
  for (const rawItem of rawItems) {
    let title = String(rawItem.title ?? "").trim();
    const source = String(rawItem.source ?? "").trim();
    if (title === "") {
      continue;
    }

    // Titles end with " - Source name"; the source is shown separately.
    if (source !== "" && title.endsWith(` - ${source}`)) {
      title = title.slice(0, -(source.length + 3));
    }

    items.push({
      title: title,
      source: source,
      url: String(rawItem.link ?? ""),
    });
  }
  return requireItems(items, sourceName);
}

// ---------- Wikipedia ----------

function formatUtcDate(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}/${month}/${day}`;
}

function daysAgoUtc(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date;
}

// Returns the API response for the given day, or null if that day is not published yet.
async function fetchWikipediaDay(language, dateString) {
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${language}.wikipedia/all-access/${dateString}`;
  const response = await fetchWithTimeout(url);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.json();
}

async function fetchWikipedia(language) {
  // Use yesterday (UTC). If it is not published yet, use the day before.
  let dateString = formatUtcDate(daysAgoUtc(1));
  let data = await fetchWikipediaDay(language, dateString);
  if (data === null) {
    dateString = formatUtcDate(daysAgoUtc(2));
    data = await fetchWikipediaDay(language, dateString);
  }
  if (data === null) {
    throw new Error(`No Wikipedia top list for ${language} yesterday or the day before`);
  }

  const articles = data?.items?.[0]?.articles;
  if (!Array.isArray(articles)) {
    throw new Error(`Unexpected Wikipedia response for ${language}`);
  }

  const { mainPage, specialPrefix } = WIKIPEDIA_LANGUAGES[language];
  const items = [];
  for (const article of articles) {
    const name = String(article.article ?? "");
    if (name === "" || name === mainPage || name.startsWith("Special:") || name.startsWith(specialPrefix)) {
      continue;
    }

    items.push({
      title: name.replaceAll("_", " "),
      views: Number(article.views) || 0,
      url: `https://${language}.wikipedia.org/wiki/${encodeURIComponent(name)}`,
    });
  }

  return { date: dateString.replaceAll("/", "-"), items: requireItems(items, `Wikipedia ${language}`) };
}

// ---------- Hacker News ----------

async function fetchHackerNews(url, sourceName) {
  const data = await fetchJson(url);
  if (!Array.isArray(data?.hits)) {
    throw new Error(`Unexpected ${sourceName} response`);
  }

  const items = [];
  for (const hit of data.hits) {
    const title = String(hit.title ?? "").trim();
    if (title === "") {
      continue;
    }

    const discussionUrl = `https://news.ycombinator.com/item?id=${encodeURIComponent(hit.objectID)}`;
    items.push({
      title: title,
      // "Ask HN" and similar posts have no external URL; link to the discussion instead.
      url: hit.url ? String(hit.url) : discussionUrl,
      points: Number(hit.points) || 0,
      comments: Number(hit.num_comments) || 0,
      discussionUrl: discussionUrl,
    });
  }
  return requireItems(items, sourceName);
}

// ---------- AI ----------

// Google News search for AI stories from the last day.
const AI_NEWS_URL = "https://news.google.com/rss/search?q=AI%20when%3A1d&hl=en-US&gl=US&ceid=US:en";

async function fetchAiHackerNews() {
  // Stories mentioning AI from the last 24 hours with more than 20 points, most points first.
  const since = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  const filters = encodeURIComponent(`created_at_i>${since},points>20`);
  const url = `https://hn.algolia.com/api/v1/search?query=AI&tags=story&numericFilters=${filters}&hitsPerPage=50`;
  const items = await fetchHackerNews(url, "Hacker News AI");
  return items.sort((a, b) => b.points - a.points);
}

async function fetchHuggingFaceModels() {
  const data = await fetchJson("https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=20");
  if (!Array.isArray(data)) {
    throw new Error("Unexpected Hugging Face models response");
  }

  const items = [];
  for (const model of data) {
    const id = String(model.id ?? "");
    if (id === "") {
      continue;
    }
    items.push({
      title: id,
      task: String(model.pipeline_tag ?? ""),
      likes: Number(model.likes) || 0,
      downloads: Number(model.downloads) || 0,
      url: `https://huggingface.co/${id}`,
    });
  }
  return requireItems(items, "Hugging Face models");
}

async function fetchHuggingFacePapers() {
  const data = await fetchJson("https://huggingface.co/api/daily_papers?limit=50");
  if (!Array.isArray(data)) {
    throw new Error("Unexpected Hugging Face papers response");
  }

  const items = [];
  for (const entry of data) {
    const paper = entry.paper ?? {};
    const title = String(paper.title ?? entry.title ?? "").trim();
    const id = String(paper.id ?? "");
    if (title === "" || id === "") {
      continue;
    }
    items.push({
      title: title,
      upvotes: Number(paper.upvotes) || 0,
      comments: Number(entry.numComments) || 0,
      url: `https://huggingface.co/papers/${encodeURIComponent(id)}`,
    });
  }
  // The API returns the newest papers first; show the most upvoted.
  items.sort((a, b) => b.upvotes - a.upvotes);
  return requireItems(items, "Hugging Face papers");
}

async function fetchHuggingFaceSpaces() {
  const data = await fetchJson("https://huggingface.co/api/spaces?sort=trendingScore&direction=-1&limit=20");
  if (!Array.isArray(data)) {
    throw new Error("Unexpected Hugging Face Spaces response");
  }

  const items = [];
  for (const space of data) {
    const id = String(space.id ?? "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(id)) {
      continue;
    }
    items.push({
      title: id,
      sdk: String(space.sdk ?? ""),
      likes: Number(space.likes) || 0,
      url: `https://huggingface.co/spaces/${id}`,
    });
  }
  return requireItems(items, "Hugging Face Spaces");
}

// ---------- Tech ----------

async function fetchShowHackerNews() {
  // Show HN posts from the last 3 days with more than 5 points, most points first.
  const since = Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60;
  const filters = encodeURIComponent(`created_at_i>${since},points>5`);
  const url = `https://hn.algolia.com/api/v1/search?tags=show_hn&numericFilters=${filters}&hitsPerPage=50`;
  const items = await fetchHackerNews(url, "Show HN");
  for (const item of items) {
    // Every title starts with "Show HN: "; the section heading already says it.
    item.title = item.title.replace(/^Show HN:\s*/i, "");
  }
  return items.sort((a, b) => b.points - a.points);
}

async function fetchTechmeme() {
  const xml = await fetchText("https://www.techmeme.com/feed.xml");
  const rawItems = parseRssItems(xml, "Techmeme");

  const items = [];
  for (const rawItem of rawItems) {
    let title = String(rawItem.title ?? "").trim();
    if (title === "") {
      continue;
    }
    // Titles end with "(Author/Publication)"; the source is shown separately.
    let source = "";
    const sourceMatch = title.match(/\s\(([^()]+)\)$/);
    if (sourceMatch) {
      source = sourceMatch[1];
      title = title.slice(0, sourceMatch.index);
    }
    items.push({ title: title, source: source, url: String(rawItem.link ?? "") });
  }
  return requireItems(items, "Techmeme");
}

async function fetchLobsters() {
  const data = await fetchJson("https://lobste.rs/hottest.json");
  if (!Array.isArray(data)) {
    throw new Error("Unexpected Lobsters response");
  }

  const items = [];
  for (const story of data) {
    const title = String(story.title ?? "").trim();
    if (title === "") {
      continue;
    }
    const discussionUrl = String(story.comments_url ?? "");
    items.push({
      title: title,
      // Text posts have no external URL; link to the discussion instead.
      url: story.url ? String(story.url) : discussionUrl,
      points: Number(story.score) || 0,
      comments: Number(story.comment_count) || 0,
      discussionUrl: discussionUrl,
      tags: Array.isArray(story.tags) ? story.tags.map(String) : [],
    });
  }
  return requireItems(items, "Lobsters");
}

// The most popular articles of the last day.
async function fetchDevTo() {
  const data = await fetchJson("https://dev.to/api/articles?top=1&per_page=30");
  if (!Array.isArray(data)) {
    throw new Error("Unexpected dev.to response");
  }

  const items = [];
  for (const article of data) {
    const title = String(article.title ?? "").trim();
    if (title === "") {
      continue;
    }
    items.push({
      title: title,
      author: String(article.user?.name ?? ""),
      reactions: Number(article.public_reactions_count) || 0,
      comments: Number(article.comments_count) || 0,
      tags: Array.isArray(article.tag_list) ? article.tag_list.map(String) : [],
      url: String(article.url ?? ""),
    });
  }
  items.sort((a, b) => b.reactions - a.reactions);
  return requireItems(items, "dev.to");
}

// The full catalog (about 2 MB); only the most recently added entries are kept.
async function fetchCisaExploitedVulnerabilities() {
  const data = await fetchJson("https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json");
  if (!Array.isArray(data?.vulnerabilities)) {
    throw new Error("Unexpected CISA response");
  }

  const entries = data.vulnerabilities.filter(
    (entry) => /^CVE-\d{4}-\d+$/.test(String(entry.cveID)) && /^\d{4}-\d{2}-\d{2}$/.test(String(entry.dateAdded))
  );
  // Newest first. The dates are YYYY-MM-DD, so comparing them as text works.
  entries.sort((a, b) => b.dateAdded.localeCompare(a.dateAdded));

  const items = [];
  for (const entry of entries) {
    const title = String(entry.vulnerabilityName ?? "").trim();
    if (title === "") {
      continue;
    }
    items.push({
      title: title,
      cveId: entry.cveID,
      dateAdded: entry.dateAdded,
      url: `https://nvd.nist.gov/vuln/detail/${entry.cveID}`,
    });
  }
  return requireItems(items, "CISA exploited vulnerabilities");
}

// GitHub has no API for its trending page, so this reads the page's HTML. If GitHub
// changes the page layout, this fails (and the previous list is kept).
function decodeHtmlEntities(text) {
  return text
    .replace(/&#(\d+);/g, (match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (match, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function htmlToText(html) {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

async function fetchGitHubTrending() {
  const html = await fetchText("https://github.com/trending?since=daily");
  // Each repository is one <article class="Box-row"> block.
  const blocks = html.split('<article class="Box-row"').slice(1);

  const items = [];
  for (const block of blocks) {
    const nameMatch = block.match(/<h2[^>]*>\s*<a[^>]*href="\/([\w.-]+\/[\w.-]+)"/);
    if (!nameMatch) {
      continue;
    }
    const descriptionMatch = block.match(/<p class="col-9[^"]*">([\s\S]*?)<\/p>/);
    const languageMatch = block.match(/itemprop="programmingLanguage">([^<]*)</);
    const starsMatch = block.match(/\/stargazers"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)\s*<\/a>/);
    const starsTodayMatch = block.match(/([\d,]+) stars today/);

    items.push({
      title: nameMatch[1],
      description: descriptionMatch ? htmlToText(descriptionMatch[1]) : "",
      language: languageMatch ? htmlToText(languageMatch[1]) : "",
      stars: starsMatch ? Number(starsMatch[1].replaceAll(",", "")) : 0,
      starsToday: starsTodayMatch ? Number(starsTodayMatch[1].replaceAll(",", "")) : 0,
      url: `https://github.com/${nameMatch[1]}`,
    });
  }
  return requireItems(items, "GitHub Trending");
}

// ---------- GitHub ----------

async function fetchGitHub() {
  const since = formatUtcDate(daysAgoUtc(7)).replaceAll("/", "-");
  const url = `https://api.github.com/search/repositories?q=created:>${since}&sort=stars&order=desc&per_page=${MAX_ITEMS}`;

  const headers = { Accept: "application/vnd.github+json" };
  // In GitHub Actions the built-in token gives a higher rate limit than anonymous requests.
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const data = await fetchJson(url, headers);
  if (!Array.isArray(data?.items)) {
    throw new Error("Unexpected GitHub response");
  }

  const items = [];
  for (const repo of data.items) {
    const name = String(repo.full_name ?? "");
    if (name === "") {
      continue;
    }
    items.push({
      title: name,
      description: String(repo.description ?? ""),
      stars: Number(repo.stargazers_count) || 0,
      language: String(repo.language ?? ""),
      url: String(repo.html_url ?? ""),
    });
  }
  return requireItems(items, "GitHub");
}

// ---------- Markets ----------

// RSS feeds of news sites (CNBC, MarketWatch). Their titles can still contain
// HTML entities such as &#x2019; after XML parsing.
async function fetchNewsFeed(url, sourceName) {
  const xml = await fetchText(url);
  const rawItems = parseRssItems(xml, sourceName);

  const items = [];
  for (const rawItem of rawItems) {
    const title = decodeHtmlEntities(String(rawItem.title ?? "")).trim();
    if (title === "") {
      continue;
    }
    items.push({ title: title, source: "", url: String(rawItem.link ?? "") });
  }
  return requireItems(items, sourceName);
}

const CNBC_TOP_NEWS_URL = "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114";
const MARKETWATCH_TOP_STORIES_URL = "https://feeds.content.dowjones.io/public/rss/mw_topstories";

// Polymarket prediction markets: the events with the most money traded in the last 24 hours.
// The response is large (often several MB), because each event includes all its markets.
async function fetchPolymarket() {
  const data = await fetchJson(
    `https://gamma-api.polymarket.com/events?order=volume24hr&ascending=false&closed=false&limit=${MAX_ITEMS}`
  );
  if (!Array.isArray(data)) {
    throw new Error("Unexpected Polymarket response");
  }

  const items = [];
  for (const event of data) {
    const title = String(event.title ?? "").trim();
    const slug = String(event.slug ?? "");
    if (title === "" || !/^[\w-]+$/.test(slug)) {
      continue;
    }
    items.push({
      title: title,
      volume24h: numberOrNull(event.volume24hr) ?? 0,
      leadingMarket: findLeadingMarket(event.markets),
      url: `https://polymarket.com/event/${slug}`,
    });
  }
  return requireItems(items, "Polymarket");
}

// An event has one or more markets (for example one per date: "... through January 31?").
// Returns the open market with the most trading in the last 24 hours as
// { label, outcome, probability }, or null if no market can be read.
// For Yes/No markets the outcome is "Yes"; otherwise it is the most likely outcome.
function findLeadingMarket(markets) {
  if (!Array.isArray(markets)) {
    return null;
  }

  let leading = null;
  for (const market of markets) {
    if (market.closed === true) {
      continue;
    }
    if (leading === null || (Number(market.volume24hr) || 0) > (Number(leading.volume24hr) || 0)) {
      leading = market;
    }
  }
  if (leading === null) {
    return null;
  }

  // outcomes and outcomePrices are JSON text inside the JSON, e.g. "[\"Yes\", \"No\"]".
  let outcomes;
  let prices;
  try {
    outcomes = JSON.parse(leading.outcomes);
    prices = JSON.parse(leading.outcomePrices).map(Number);
  } catch (error) {
    console.error(`Polymarket market "${leading.question}" has unreadable outcomes, showing no odds: ${error.message}`);
    return null;
  }
  if (!Array.isArray(outcomes) || !Array.isArray(prices) || outcomes.length !== prices.length || outcomes.length === 0) {
    return null;
  }

  let index = outcomes.indexOf("Yes");
  if (index === -1) {
    index = 0;
    for (let i = 1; i < prices.length; i++) {
      if (prices[i] > prices[index]) {
        index = i;
      }
    }
  }
  if (!Number.isFinite(prices[index])) {
    return null;
  }
  return {
    label: String(leading.groupItemTitle || leading.question || ""),
    outcome: String(outcomes[index]),
    probability: prices[index],
  };
}

// ApeWisdom counts how often each ticker is mentioned on stock forums on Reddit
// (r/wallstreetbets and others). "mentions" covers the last 24 hours.
async function fetchRedditStockMentions() {
  const data = await fetchJson("https://apewisdom.io/api/v1.0/filter/all-stocks/page/1");
  if (!Array.isArray(data?.results)) {
    throw new Error("Unexpected ApeWisdom response");
  }

  const items = [];
  for (const entry of data.results) {
    const ticker = String(entry.ticker ?? "").trim();
    if (!/^[A-Z0-9.-]{1,10}$/.test(ticker)) {
      continue;
    }
    const name = decodeHtmlEntities(String(entry.name ?? "")).trim();
    items.push({
      title: name === "" ? ticker : `${name} (${ticker})`,
      mentions: Number(entry.mentions) || 0,
      mentionsDayBefore: numberOrNull(entry.mentions_24h_ago),
      upvotes: Number(entry.upvotes) || 0,
      url: `https://apewisdom.io/stocks/${encodeURIComponent(ticker)}/`,
    });
  }
  return requireItems(items, "Reddit stock mentions");
}

// Yahoo Finance's predefined screeners, "day_gainers" and "day_losers" (US stocks).
// Unofficial and undocumented, so it may stop working.
async function fetchYahooScreener(screenerId, sourceName) {
  const data = await fetchJson(
    `https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds=${screenerId}&count=${MAX_ITEMS}`
  );
  const quotes = data?.finance?.result?.[0]?.quotes;
  if (!Array.isArray(quotes)) {
    throw new Error(`Unexpected ${sourceName} response`);
  }

  const items = [];
  for (const quote of quotes) {
    const symbol = String(quote.symbol ?? "");
    if (!/^[A-Z0-9.^=-]{1,12}$/.test(symbol)) {
      continue;
    }
    const name = String(quote.displayName || quote.shortName || quote.longName || "").trim();
    items.push({
      title: name === "" ? symbol : `${name} (${symbol})`,
      price: numberOrNull(quote.regularMarketPrice),
      changePercent: numberOrNull(quote.regularMarketChangePercent),
      volume: numberOrNull(quote.regularMarketVolume),
      marketCap: numberOrNull(quote.marketCap),
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
    });
  }
  return requireItems(items, sourceName);
}

// The SEC's feed of the latest 8-K filings (announcements of major company events).
// The SEC blocks requests whose User-Agent has no contact email, so this needs
// SEC_CONTACT_EMAIL (a secret in GitHub Actions).
const atomParser = new XMLParser({
  ignoreAttributes: false,
  isArray: (name) => name === "entry",
});

async function fetchSecFilings() {
  const contactEmail = String(process.env.SEC_CONTACT_EMAIL ?? "").trim();
  if (contactEmail === "") {
    throw new Error("SEC_CONTACT_EMAIL is not set; the SEC requires a contact email in the User-Agent");
  }

  const xml = await fetchText("https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&count=40&output=atom", {
    "User-Agent": `trends-watcher/1.0 ${contactEmail}`,
  });
  const entries = atomParser.parse(xml)?.feed?.entry;
  if (!Array.isArray(entries)) {
    throw new Error("No <entry> elements in SEC filings");
  }

  const items = [];
  const seenIds = new Set();
  for (const entry of entries) {
    // Titles look like "8-K - GoPro, Inc. (0001500435) (Filer)".
    const titleMatch = String(entry.title ?? "").match(/^(\S+) - (.+) \(\d{10}\) \([^()]+\)$/);
    const id = String(entry.id ?? "");
    if (!titleMatch || seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);

    // The summary lists the announced events, e.g. "<br>Item 2.01: Completion of Acquisition ...".
    const summary = String(entry.summary?.["#text"] ?? "");
    const events = [];
    for (const match of summary.matchAll(/Item \d+\.\d+: ([^<\n]+)/g)) {
      events.push(match[1].trim());
    }

    items.push({
      title: titleMatch[2],
      form: titleMatch[1],
      filedAt: String(entry.updated ?? ""),
      events: events,
      url: String(entry.link?.["@_href"] ?? ""),
    });
  }
  return requireItems(items, "SEC filings");
}

// ---------- Mastodon ----------

async function fetchMastodon() {
  const data = await fetchJson("https://mastodon.social/api/v1/trends/tags");
  if (!Array.isArray(data)) {
    throw new Error("Unexpected Mastodon response");
  }

  const items = [];
  for (const tag of data) {
    const name = String(tag.name ?? "");
    if (name === "") {
      continue;
    }
    // history[0] is today: how many posts used the tag and how many accounts posted them.
    const today = Array.isArray(tag.history) ? tag.history[0] : undefined;
    items.push({
      title: `#${name}`,
      uses: today ? Number(today.uses) || 0 : 0,
      accounts: today ? Number(today.accounts) || 0 : 0,
      url: String(tag.url ?? ""),
    });
  }
  return requireItems(items, "Mastodon");
}

// ---------- Bluesky ----------

async function fetchBluesky() {
  // Unofficial endpoint, may change.
  const data = await fetchJson("https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics");
  if (!Array.isArray(data?.topics)) {
    throw new Error("Unexpected Bluesky response");
  }

  const items = [];
  for (const topic of data.topics) {
    const title = String(topic.displayName ?? topic.topic ?? "").trim();
    if (title === "") {
      continue;
    }
    // Links are relative paths on bsky.app, e.g. /profile/did:plc:.../feed/...
    const link = String(topic.link ?? "");
    items.push({
      title: title,
      description: String(topic.description ?? ""),
      url: link.startsWith("/") ? `https://bsky.app${link}` : link,
    });
  }
  return requireItems(items, "Bluesky");
}

// ---------- CoinGecko ----------

async function fetchCoinGecko() {
  const data = await fetchJson("https://api.coingecko.com/api/v3/search/trending");
  if (!Array.isArray(data?.coins)) {
    throw new Error("Unexpected CoinGecko response");
  }

  const items = [];
  for (const entry of data.coins) {
    const coin = entry.item ?? {};
    const name = String(coin.name ?? "");
    if (name === "") {
      continue;
    }
    const priceUsd = Number(coin.data?.price);
    const change24h = Number(coin.data?.price_change_percentage_24h?.usd);
    items.push({
      title: `${name} (${String(coin.symbol ?? "")})`,
      rank: Number(coin.market_cap_rank) || null,
      priceUsd: Number.isFinite(priceUsd) ? priceUsd : null,
      change24h: Number.isFinite(change24h) ? change24h : null,
      url: `https://www.coingecko.com/en/coins/${encodeURIComponent(String(coin.id ?? ""))}`,
    });
  }
  return requireItems(items, "CoinGecko");
}

// ---------- Apple App Store ----------

async function fetchAppleTopFreeApps() {
  const data = await fetchJson("https://rss.marketingtools.apple.com/api/v2/us/apps/top-free/25/apps.json");
  const results = data?.feed?.results;
  if (!Array.isArray(results)) {
    throw new Error("Unexpected Apple response");
  }

  const items = [];
  for (const app of results) {
    const name = String(app.name ?? "");
    if (name === "") {
      continue;
    }
    items.push({
      title: name,
      developer: String(app.artistName ?? ""),
      url: String(app.url ?? ""),
    });
  }
  return requireItems(items, "Apple top free apps");
}

// ---------- Main ----------

async function readPreviousData() {
  try {
    const text = await readFile(OUTPUT_FILE, "utf8");
    return JSON.parse(text);
  } catch (error) {
    if (error.code === "ENOENT") {
      console.log("No previous data/trends.json, starting fresh.");
    } else {
      console.error(`Could not read previous data/trends.json, starting fresh: ${error.message}`);
    }
    return {};
  }
}

// Runs one fetcher. Returns its result, or null if it failed (the failure is logged).
async function tryFetch(sourceName, fetcher) {
  try {
    const value = await fetcher();
    console.log(`${sourceName}: ok`);
    return value;
  } catch (error) {
    console.error(`${sourceName} failed, keeping previous data: ${error.message}`);
    return null;
  }
}

function list(items) {
  return { fetchedAt: new Date().toISOString(), items: items };
}

async function main() {
  const previous = await readPreviousData();
  let successCount = 0;
  let failureCount = 0;

  // Start from the previous data, so a failed list keeps its old items and fetchedAt.
  // Only configured countries/languages are copied, so removed ones disappear.
  const result = {
    googleTrends: {},
    googleNews: {},
    wikipedia: {},
    hackerNews: previous.hackerNews ?? null,
    github: previous.github ?? null,
    githubTrending: previous.githubTrending ?? null,
    showHackerNews: previous.showHackerNews ?? null,
    techmeme: previous.techmeme ?? null,
    lobsters: previous.lobsters ?? null,
    cisaVulnerabilities: previous.cisaVulnerabilities ?? null,
    bluesky: previous.bluesky ?? null,
    mastodon: previous.mastodon ?? null,
    coingecko: previous.coingecko ?? null,
    appleApps: previous.appleApps ?? null,
    aiNews: previous.aiNews ?? null,
    aiHackerNews: previous.aiHackerNews ?? null,
    huggingFaceModels: previous.huggingFaceModels ?? null,
    huggingFacePapers: previous.huggingFacePapers ?? null,
    huggingFaceSpaces: previous.huggingFaceSpaces ?? null,
    devTo: previous.devTo ?? null,
    polymarket: previous.polymarket ?? null,
    redditStocks: previous.redditStocks ?? null,
    stockGainers: previous.stockGainers ?? null,
    stockLosers: previous.stockLosers ?? null,
    cnbc: previous.cnbc ?? null,
    marketWatch: previous.marketWatch ?? null,
    secFilings: previous.secFilings ?? null,
    // Snapshots in an older format (without "titles") are dropped.
    history: Array.isArray(previous.history) ? previous.history.filter((entry) => entry.titles) : [],
    // Written by analyze-trends.js (topics seen in recent runs); kept as it is here.
    recentTopics: previous.recentTopics ?? [],
  };

  // Google Trends titles fetched in this run, for the history snapshot.
  // Keys look like "googleTrends:US". Failed countries are left out.
  const snapshot = { time: new Date().toISOString(), titles: {} };

  for (const country of GOOGLE_TRENDS_COUNTRIES) {
    result.googleTrends[country] = previous.googleTrends?.[country] ?? null;
    const items = await tryFetch(`Google Trends ${country}`, () => fetchGoogleTrends(country));
    if (items) {
      result.googleTrends[country] = list(items);
      snapshot.titles[`googleTrends:${country}`] = items.map((item) => item.title);
      successCount++;
    } else {
      failureCount++;
    }
  }

  for (const feedName of Object.keys(GOOGLE_NEWS_FEEDS)) {
    result.googleNews[feedName] = previous.googleNews?.[feedName] ?? null;
    const items = await tryFetch(`Google News ${feedName}`, () => fetchGoogleNews(GOOGLE_NEWS_FEEDS[feedName], `Google News ${feedName}`));
    if (items) {
      result.googleNews[feedName] = list(items);
      successCount++;
    } else {
      failureCount++;
    }
  }

  for (const language of Object.keys(WIKIPEDIA_LANGUAGES)) {
    result.wikipedia[language] = previous.wikipedia?.[language] ?? null;
    const wiki = await tryFetch(`Wikipedia ${language}`, () => fetchWikipedia(language));
    if (wiki) {
      result.wikipedia[language] = { ...list(wiki.items), date: wiki.date };
      successCount++;
    } else {
      failureCount++;
    }
  }

  const singleSources = [
    ["hackerNews", "Hacker News", () => fetchHackerNews("https://hn.algolia.com/api/v1/search?tags=front_page", "Hacker News")],
    ["github", "GitHub", fetchGitHub],
    ["githubTrending", "GitHub Trending", fetchGitHubTrending],
    ["showHackerNews", "Show HN", fetchShowHackerNews],
    ["techmeme", "Techmeme", fetchTechmeme],
    ["lobsters", "Lobsters", fetchLobsters],
    ["cisaVulnerabilities", "CISA exploited vulnerabilities", fetchCisaExploitedVulnerabilities],
    ["bluesky", "Bluesky", fetchBluesky],
    ["mastodon", "Mastodon", fetchMastodon],
    ["coingecko", "CoinGecko", fetchCoinGecko],
    ["appleApps", "Apple top free apps", fetchAppleTopFreeApps],
    ["aiNews", "Google News AI", () => fetchGoogleNews(AI_NEWS_URL, "Google News AI")],
    ["aiHackerNews", "Hacker News AI", fetchAiHackerNews],
    ["huggingFaceModels", "Hugging Face models", fetchHuggingFaceModels],
    ["huggingFacePapers", "Hugging Face papers", fetchHuggingFacePapers],
    ["huggingFaceSpaces", "Hugging Face Spaces", fetchHuggingFaceSpaces],
    ["devTo", "dev.to", fetchDevTo],
    ["polymarket", "Polymarket", fetchPolymarket],
    ["redditStocks", "Reddit stock mentions", fetchRedditStockMentions],
    ["stockGainers", "Stock gainers", () => fetchYahooScreener("day_gainers", "Stock gainers")],
    ["stockLosers", "Stock losers", () => fetchYahooScreener("day_losers", "Stock losers")],
    ["cnbc", "CNBC", () => fetchNewsFeed(CNBC_TOP_NEWS_URL, "CNBC")],
    ["marketWatch", "MarketWatch", () => fetchNewsFeed(MARKETWATCH_TOP_STORIES_URL, "MarketWatch")],
    ["secFilings", "SEC filings", fetchSecFilings],
  ];
  for (const [key, sourceName, fetcher] of singleSources) {
    const items = await tryFetch(sourceName, fetcher);
    if (items) {
      result[key] = list(items);
      successCount++;
    } else {
      failureCount++;
    }
  }

  if (successCount === 0) {
    console.error(`All ${failureCount} sources failed. data/trends.json was not changed.`);
    process.exit(1);
  }

  // Add this run to the history and drop snapshots older than HISTORY_HOURS.
  if (Object.keys(snapshot.titles).length > 0) {
    result.history.push(snapshot);
  }
  const oldestAllowed = Date.now() - HISTORY_HOURS * 60 * 60 * 1000;
  result.history = result.history.filter((entry) => new Date(entry.time).getTime() >= oldestAllowed);

  await mkdir(new URL("../data/", import.meta.url), { recursive: true });
  await writeFile(OUTPUT_FILE, JSON.stringify(result, null, 2) + "\n");
  console.log(`Wrote data/trends.json (${successCount} ok, ${failureCount} failed).`);
}

main();
