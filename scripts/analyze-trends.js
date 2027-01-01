// Runs after fetch-trends.js. Uses a small embedding model (on the CPU) to:
// 1. tag every item with one of the topics defined in tags.json,
// 2. group items that are about the same story, so the page can show
//    stories that appear in several different sources, and
// 3. mark items whose topic was not seen in any run in the last few hours.
//
// The results are written back into data/trends.json: "tag" and "newTopic" fields
// on the items, an "analysis" object with the story groups, and "recentTopics",
// the memory used for step 3.

import { readFile, writeFile } from "node:fs/promises";
import {
  MODEL_NAME,
  SAME_STORY_SIMILARITY,
  loadEmbedder,
  cosine,
  normalize,
  trainTagClassifier,
  classify,
} from "./text-model.js";

const DATA_FILE = new URL("../data/trends.json", import.meta.url);
const TAGS_FILE = new URL("../tags.json", import.meta.url);
const TRAINING_FILE = new URL("../analysis/training-items.json", import.meta.url);

const MAX_STORIES = 40;
// A story goes in "In multiple places: technology" when it has one of these tags,
// or when every source it was found in is one of the tech sources.
const TECH_TAGS = ["technology", "ai"];
const TECH_FAMILIES = ["Hacker News", "Techmeme", "Lobsters", "GitHub", "dev.to"];
// An item is a "new topic" when nothing similar was seen in any run during this time.
const RECENT_TOPIC_HOURS = 6;

// ---------- Collecting items ----------

// Every list on the page, with a function that gives the text to embed for one item.
// "family" is the source used to decide whether a story appears in different places:
// Google News US and Google News World are the same source, for example.
// Lists with groupable: false are tagged but not used for story groups.
// Lists with a fixedTag are always about one topic, so the model is not asked.
function describeLists(trends) {
  const lists = [];
  const title = (item) => item.title;
  const titleAndDescription = (item) => `${item.title}. ${item.description || ""}`;

  for (const country of Object.keys(trends.googleTrends || {})) {
    lists.push({
      data: trends.googleTrends[country],
      label: `Google Trends ${country}`,
      family: "Google Trends",
      groupable: true,
      // Trending searches are short ("marco rubio"); the related headline says what they are about.
      getText: (item) => `${item.title}. ${item.newsTitle || ""}`,
      getUrl: (item) => item.newsUrl,
    });
  }
  for (const edition of Object.keys(trends.googleNews || {})) {
    lists.push({
      data: trends.googleNews[edition],
      label: `Google News ${edition}`,
      family: "Google News",
      groupable: true,
      getText: title,
      getUrl: (item) => item.url,
    });
  }
  for (const language of Object.keys(trends.wikipedia || {})) {
    lists.push({
      data: trends.wikipedia[language],
      label: `Wikipedia ${language}`,
      family: "Wikipedia",
      groupable: true,
      getText: title,
      getUrl: (item) => item.url,
    });
  }

  // [key in trends.json, label, family, groupable, text to embed, fixed tag]
  const single = [
    ["hackerNews", "Hacker News", "Hacker News", true, title, null],
    ["bluesky", "Bluesky", "Bluesky", true, titleAndDescription, null],
    ["aiNews", "Google News AI", "Google News", true, title, null],
    ["aiHackerNews", "Hacker News AI", "Hacker News", true, title, null],
    ["showHackerNews", "Show HN", "Hacker News", true, title, null],
    ["techmeme", "Techmeme", "Techmeme", true, title, null],
    ["lobsters", "Lobsters", "Lobsters", true, title, null],
    // Repo names say little, so the description is part of the text.
    ["githubTrending", "GitHub Trending", "GitHub", true, titleAndDescription, null],
    ["devTo", "dev.to", "dev.to", true, title, null],
    ["polymarket", "Polymarket", "Polymarket", true, title, null],
    ["cnbc", "CNBC", "CNBC", true, title, null],
    ["marketWatch", "MarketWatch", "MarketWatch", true, title, null],
    ["cisaVulnerabilities", "CISA", "CISA", false, title, "technology"],
    // Company names and tickers: too short to group, and always about markets.
    ["redditStocks", "Reddit stock mentions", "Reddit", false, title, "markets"],
    ["stockGainers", "Stock gainers", "Yahoo Finance", false, title, "markets"],
    ["stockLosers", "Stock losers", "Yahoo Finance", false, title, "markets"],
    ["secFilings", "SEC filings", "SEC", false, title, "markets"],
    ["github", "GitHub", "GitHub", false, titleAndDescription, null],
    ["mastodon", "Mastodon", "Mastodon", false, title, null],
    ["coingecko", "CoinGecko", "CoinGecko", false, title, "crypto"],
    ["appleApps", "App Store", "App Store", false, title, null],
    ["huggingFaceModels", "Hugging Face models", "Hugging Face", false, title, "ai"],
    ["huggingFacePapers", "Hugging Face papers", "Hugging Face", false, title, "ai"],
    ["huggingFaceSpaces", "Hugging Face Spaces", "Hugging Face", false, title, "ai"],
  ];
  for (const [key, label, family, groupable, getText, fixedTag] of single) {
    lists.push({ data: trends[key], label, family, groupable, getText, fixedTag, getUrl: (item) => item.url });
  }

  return lists.filter((list) => list.data && Array.isArray(list.data.items));
}

// ---------- Grouping ----------

// Greedy grouping: each item joins the most similar existing group if it is
// similar enough to the group's average vector, otherwise it starts a new group.
function groupItems(entries) {
  const groups = [];
  for (const entry of entries) {
    let bestGroup = null;
    let bestSimilarity = SAME_STORY_SIMILARITY;
    for (const group of groups) {
      const similarity = cosine(entry.vector, group.centroid);
      if (similarity >= bestSimilarity) {
        bestSimilarity = similarity;
        bestGroup = group;
      }
    }

    if (bestGroup === null) {
      groups.push({ entries: [entry], sum: [...entry.vector], centroid: entry.vector });
      continue;
    }
    bestGroup.entries.push(entry);
    for (let i = 0; i < entry.vector.length; i++) {
      bestGroup.sum[i] += entry.vector[i];
    }
    bestGroup.centroid = normalize(bestGroup.sum);
  }
  return groups;
}

function buildStories(groups) {
  const stories = [];
  for (const group of groups) {
    const families = [];
    for (const entry of group.entries) {
      if (!families.includes(entry.family)) {
        families.push(entry.family);
      }
    }
    if (families.length < 2) {
      continue;
    }

    // Use a news headline as the story title when there is one: it says the most.
    const headline = group.entries.find((entry) => entry.family === "Google News") || group.entries[0];
    const onlyTechSources = families.every((family) => TECH_FAMILIES.includes(family));
    stories.push({
      title: headline.item.title,
      tag: headline.item.tag,
      newTopic: group.entries.every((entry) => entry.item.newTopic === true),
      technology: TECH_TAGS.includes(headline.item.tag) || onlyTechSources,
      families: families,
      items: group.entries.map((entry) => ({
        title: entry.item.title,
        url: entry.getUrl(entry.item),
        source: entry.label,
      })),
    });
  }

  stories.sort((a, b) => b.families.length - a.families.length || b.items.length - a.items.length);
  return stories.slice(0, MAX_STORIES);
}

// ---------- New topics ----------

// recentTopics in data/trends.json: [{ title, text, lastSeen }] for every groupable item
// seen in the last RECENT_TOPIC_HOURS. It comes from the file, so check its shape.
function readRecentTopics(trends) {
  if (!Array.isArray(trends.recentTopics)) {
    return [];
  }
  return trends.recentTopics.filter(
    (topic) =>
      topic !== null &&
      typeof topic.title === "string" &&
      typeof topic.text === "string" &&
      !Number.isNaN(Date.parse(topic.lastSeen))
  );
}

// An item is new when no earlier item had the same title or a similar text.
// Without earlier topics (the first run) there is nothing to compare with, so nothing is new.
async function markNewTopics(embed, entries, previousTopics) {
  const previousTitles = new Set(previousTopics.map((topic) => topic.title));
  let previousVectors = [];
  if (previousTopics.length > 0) {
    previousVectors = await embed(previousTopics.map((topic) => topic.text));
  }

  for (const entry of entries) {
    if (previousTopics.length === 0 || previousTitles.has(entry.item.title)) {
      entry.item.newTopic = false;
      continue;
    }
    const seenBefore = previousVectors.some((vector) => cosine(entry.vector, vector) >= SAME_STORY_SIMILARITY);
    entry.item.newTopic = !seenBefore;
  }
}

function updateRecentTopics(entries, previousTopics, now) {
  const topicsByText = new Map();
  for (const topic of previousTopics) {
    topicsByText.set(topic.text, topic);
  }
  for (const entry of entries) {
    topicsByText.set(entry.text, { title: entry.item.title, text: entry.text, lastSeen: now.toISOString() });
  }

  const oldestAllowed = now.getTime() - RECENT_TOPIC_HOURS * 60 * 60 * 1000;
  return [...topicsByText.values()].filter((topic) => Date.parse(topic.lastSeen) >= oldestAllowed);
}

// ---------- Main ----------

async function main() {
  const startTime = Date.now();
  const trends = JSON.parse(await readFile(DATA_FILE, "utf8"));
  const tagConfig = JSON.parse(await readFile(TAGS_FILE, "utf8"));
  const trainingItems = JSON.parse(await readFile(TRAINING_FILE, "utf8"));

  const entries = [];
  for (const list of describeLists(trends)) {
    for (const item of list.data.items) {
      entries.push({
        item: item,
        text: list.getText(item),
        label: list.label,
        family: list.family,
        groupable: list.groupable,
        fixedTag: list.fixedTag || null,
        getUrl: list.getUrl,
      });
    }
  }
  if (entries.length === 0) {
    throw new Error("No items to analyze in data/trends.json");
  }

  const embed = await loadEmbedder();
  const classifier = await trainTagClassifier(embed, tagConfig, trainingItems);
  const trainedTime = Date.now();

  const vectors = await embed(entries.map((entry) => entry.text));
  for (let i = 0; i < entries.length; i++) {
    entries[i].vector = vectors[i];
  }

  for (const entry of entries) {
    if (entry.fixedTag) {
      entry.item.tag = entry.fixedTag;
    } else {
      entry.item.tag = classify(classifier, entry.vector);
    }
  }

  // New topics and story groups only use the news-like lists (not GitHub, App Store and so on).
  const groupableEntries = entries.filter((entry) => entry.groupable);
  const previousTopics = readRecentTopics(trends);
  await markNewTopics(embed, groupableEntries, previousTopics);
  const newTopicCount = groupableEntries.filter((entry) => entry.item.newTopic).length;

  const stories = buildStories(groupItems(groupableEntries));

  const now = new Date();
  trends.analysis = {
    analyzedAt: now.toISOString(),
    model: MODEL_NAME,
    stories: stories,
  };
  trends.recentTopics = updateRecentTopics(groupableEntries, previousTopics, now);
  await writeFile(DATA_FILE, JSON.stringify(trends, null, 2) + "\n");

  const seconds = (milliseconds) => (milliseconds / 1000).toFixed(1);
  console.log(
    `Tagged ${entries.length} items, found ${stories.length} stories in several sources and ` +
      `${newTopicCount} new topics (model load and training ${seconds(trainedTime - startTime)} s, ` +
      `analysis ${seconds(Date.now() - trainedTime)} s).`
  );
}

main().catch((error) => {
  console.error(`Analysis failed, data/trends.json was not changed: ${error.message}`);
  process.exit(1);
});
