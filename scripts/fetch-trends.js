// Fetches trending lists from Google Trends, Wikipedia and Hacker News
// and writes them to data/trends.json.
//
// Each list is fetched independently. If one fails, its previous data and
// fetchedAt are kept. The script exits with an error only if every list fails.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { XMLParser } from "fast-xml-parser";

const OUTPUT_FILE = new URL("../data/trends.json", import.meta.url);
const MAX_ITEMS = 20;
const TIMEOUT_MS = 15000;

const GOOGLE_COUNTRIES = ["US", "GB", "DE", "FR", "IN", "BR", "JP", "RO"];

// The main page has a different title in each language.
const WIKIPEDIA_MAIN_PAGES = {
  en: "Main_Page",
  ro: "Pagina_principală",
};

// Wikimedia asks API clients to identify themselves with a way to contact them.
const repoUrl = process.env.GITHUB_REPOSITORY
  ? `https://github.com/${process.env.GITHUB_REPOSITORY}`
  : "local run";
const USER_AGENT = `trends-watcher/1.0 (static trends page updated by a scheduled GitHub Action; ${repoUrl})`;

async function fetchWithTimeout(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response;
}

async function fetchText(url) {
  const response = await fetchWithTimeout(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

async function fetchJson(url) {
  const response = await fetchWithTimeout(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.json();
}

// ---------- Google Trends ----------

const xmlParser = new XMLParser({
  // Always return these as arrays, even when there is only one.
  isArray: (name) => name === "item" || name === "ht:news_item",
});

async function fetchGoogleTrends(country) {
  const url = `https://trends.google.com/trending/rss?geo=${country}`;
  const xml = await fetchText(url);
  const parsed = xmlParser.parse(xml);

  const rawItems = parsed?.rss?.channel?.item;
  if (!Array.isArray(rawItems)) {
    throw new Error(`No <item> elements in Google Trends feed for ${country}`);
  }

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

  if (items.length === 0) {
    throw new Error(`Google Trends feed for ${country} has no usable items`);
  }
  return items.slice(0, MAX_ITEMS);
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

  const items = [];
  for (const article of articles) {
    const name = String(article.article ?? "");
    if (name === "" || name === WIKIPEDIA_MAIN_PAGES[language] || name.startsWith("Special:")) {
      continue;
    }

    items.push({
      title: name.replaceAll("_", " "),
      views: Number(article.views) || 0,
      url: `https://${language}.wikipedia.org/wiki/${encodeURIComponent(name)}`,
    });

    if (items.length === MAX_ITEMS) {
      break;
    }
  }

  return { date: dateString.replaceAll("/", "-"), items: items };
}

// ---------- Hacker News ----------

async function fetchHackerNews() {
  const data = await fetchJson("https://hn.algolia.com/api/v1/search?tags=front_page");
  if (!Array.isArray(data?.hits)) {
    throw new Error("Unexpected Hacker News response");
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

  return items.slice(0, MAX_ITEMS);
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

async function main() {
  const previous = await readPreviousData();

  const result = {
    googleTrends: previous.googleTrends ?? {},
    wikipedia: previous.wikipedia ?? {},
    hackerNews: previous.hackerNews ?? null,
  };

  let successCount = 0;
  let failureCount = 0;

  for (const country of GOOGLE_COUNTRIES) {
    try {
      const items = await fetchGoogleTrends(country);
      result.googleTrends[country] = { fetchedAt: new Date().toISOString(), items: items };
      successCount++;
      console.log(`Google Trends ${country}: ${items.length} items`);
    } catch (error) {
      failureCount++;
      console.error(`Google Trends ${country} failed, keeping previous data: ${error.message}`);
    }
  }

  for (const language of Object.keys(WIKIPEDIA_MAIN_PAGES)) {
    try {
      const wiki = await fetchWikipedia(language);
      result.wikipedia[language] = { fetchedAt: new Date().toISOString(), date: wiki.date, items: wiki.items };
      successCount++;
      console.log(`Wikipedia ${language} (${wiki.date}): ${wiki.items.length} items`);
    } catch (error) {
      failureCount++;
      console.error(`Wikipedia ${language} failed, keeping previous data: ${error.message}`);
    }
  }

  try {
    const items = await fetchHackerNews();
    result.hackerNews = { fetchedAt: new Date().toISOString(), items: items };
    successCount++;
    console.log(`Hacker News: ${items.length} items`);
  } catch (error) {
    failureCount++;
    console.error(`Hacker News failed, keeping previous data: ${error.message}`);
  }

  if (successCount === 0) {
    console.error(`All ${failureCount} sources failed. data/trends.json was not changed.`);
    process.exit(1);
  }

  await mkdir(new URL("../data/", import.meta.url), { recursive: true });
  await writeFile(OUTPUT_FILE, JSON.stringify(result, null, 2) + "\n");
  console.log(`Wrote data/trends.json (${successCount} ok, ${failureCount} failed).`);
}

main();
