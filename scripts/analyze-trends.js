// Runs after fetch-trends.js. Uses a small embedding model (on the CPU) to:
// 1. tag every item with one of the topics defined in tags.json, and
// 2. group items that are about the same story, so the page can show
//    stories that appear in several different sources.
//
// The results are written back into data/trends.json: a "tag" field on each
// item and an "analysis" object with the story groups.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "@huggingface/transformers";

const DATA_FILE = new URL("../data/trends.json", import.meta.url);
const TAGS_FILE = new URL("../tags.json", import.meta.url);

// The smallest and fastest sentence-embedding model that gave good groups (3 layers, 384 dimensions).
const MODEL_NAME = "Xenova/paraphrase-MiniLM-L3-v2";

// A tag's score is the average similarity to its two closest examples. Below this
// score for every tag, the item gets the fallback tag ("Other").
const MIN_TAG_SCORE = 0.25;
// Cosine similarity needed between an item and a group for the item to join the group.
const MIN_GROUP_SIMILARITY = 0.6;
const MAX_STORIES = 20;

// Cache the downloaded model in the repository folder (ignored by git, cached in the workflow).
env.cacheDir = fileURLToPath(new URL("../.model-cache/", import.meta.url));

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
    ["github", "GitHub", "GitHub", false, titleAndDescription, null],
    ["mastodon", "Mastodon", "Mastodon", false, title, null],
    ["coingecko", "CoinGecko", "CoinGecko", false, title, "crypto"],
    ["appleApps", "App Store", "App Store", false, title, null],
    ["huggingFaceModels", "Hugging Face models", "Hugging Face", false, title, "ai"],
    ["huggingFacePapers", "Hugging Face papers", "Hugging Face", false, title, "ai"],
  ];
  for (const [key, label, family, groupable, getText, fixedTag] of single) {
    lists.push({ data: trends[key], label, family, groupable, getText, fixedTag, getUrl: (item) => item.url });
  }

  return lists.filter((list) => list.data && Array.isArray(list.data.items));
}

// ---------- Math ----------

// The model returns normalized vectors, so the dot product is the cosine similarity.
function cosine(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function normalize(vector) {
  let length = 0;
  for (const value of vector) {
    length += value * value;
  }
  length = Math.sqrt(length) || 1;
  return vector.map((value) => value / length);
}

async function embedAll(extractor, texts) {
  const output = await extractor(texts, { pooling: "mean", normalize: true });
  return output.tolist();
}

// ---------- Tagging ----------

// Averaging the two closest examples is steadier than using only the closest one.
function tagScore(vector, exampleVectors) {
  const similarities = exampleVectors.map((exampleVector) => cosine(vector, exampleVector));
  similarities.sort((a, b) => b - a);
  if (similarities.length === 1) {
    return similarities[0];
  }
  return (similarities[0] + similarities[1]) / 2;
}

function chooseTag(vector, tagVectors, fallbackId) {
  let bestId = fallbackId;
  let bestScore = MIN_TAG_SCORE;
  for (const { id, vectors } of tagVectors) {
    const score = tagScore(vector, vectors);
    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId;
}

// ---------- Grouping ----------

// Greedy grouping: each item joins the most similar existing group if it is
// similar enough to the group's average vector, otherwise it starts a new group.
function groupItems(entries) {
  const groups = [];
  for (const entry of entries) {
    let bestGroup = null;
    let bestSimilarity = MIN_GROUP_SIMILARITY;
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
    stories.push({
      title: headline.item.title,
      tag: headline.item.tag,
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

// ---------- Main ----------

async function main() {
  const startTime = Date.now();
  const trends = JSON.parse(await readFile(DATA_FILE, "utf8"));
  const tagConfig = JSON.parse(await readFile(TAGS_FILE, "utf8"));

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

  const extractor = await pipeline("feature-extraction", MODEL_NAME, { dtype: "q8" });
  const loadedTime = Date.now();

  const vectors = await embedAll(extractor, entries.map((entry) => entry.text));
  for (let i = 0; i < entries.length; i++) {
    entries[i].vector = vectors[i];
  }

  const tagVectors = [];
  for (const tag of tagConfig.tags) {
    tagVectors.push({ id: tag.id, vectors: await embedAll(extractor, tag.examples) });
  }

  for (const entry of entries) {
    if (entry.fixedTag) {
      entry.item.tag = entry.fixedTag;
    } else {
      entry.item.tag = chooseTag(entry.vector, tagVectors, tagConfig.fallback.id);
    }
  }

  const groups = groupItems(entries.filter((entry) => entry.groupable));
  const stories = buildStories(groups);

  trends.analysis = {
    analyzedAt: new Date().toISOString(),
    model: MODEL_NAME,
    stories: stories,
  };
  await writeFile(DATA_FILE, JSON.stringify(trends, null, 2) + "\n");

  const seconds = (milliseconds) => (milliseconds / 1000).toFixed(1);
  console.log(
    `Tagged ${entries.length} items and found ${stories.length} stories in several sources ` +
      `(model load ${seconds(loadedTime - startTime)} s, analysis ${seconds(Date.now() - loadedTime)} s).`
  );
}

main().catch((error) => {
  console.error(`Analysis failed, data/trends.json was not changed: ${error.message}`);
  process.exit(1);
});
