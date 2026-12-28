// Measures the tagging and the story grouping on the hand-labeled test set:
//   analysis/test-items.json  items with every tag that is a fair answer
//   analysis/test-pairs.json  pairs of texts that are, or are not, the same story
// The classifier is trained on analysis/training-items.json, which shares no items with the test set.
//
// Run it after changing the model, tags.json or the training items:
//   node scripts/evaluate-analysis.js           (scores only)
//   node scripts/evaluate-analysis.js --details (also lists every mistake)

import { readFile } from "node:fs/promises";
import { MODEL_NAME, SAME_STORY_SIMILARITY, loadEmbedder, cosine, trainTagClassifier, classify } from "./text-model.js";

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
}

function percent(count, total) {
  return `${((100 * count) / total).toFixed(1)}%`;
}

async function main() {
  const showDetails = process.argv.includes("--details");
  const tagConfig = await readJson("../tags.json");
  const trainingItems = await readJson("../analysis/training-items.json");
  const testItems = await readJson("../analysis/test-items.json");
  const testPairs = await readJson("../analysis/test-pairs.json");

  const startTime = Date.now();
  const embed = await loadEmbedder();
  const classifier = await trainTagClassifier(embed, tagConfig, trainingItems);
  console.log(`Model ${MODEL_NAME}, trained in ${((Date.now() - startTime) / 1000).toFixed(1)} s.`);

  // Tags: a prediction counts as correct if it is one of the fair answers.
  const itemVectors = await embed(testItems.map((item) => item.text));
  const tagMistakes = [];
  for (let i = 0; i < testItems.length; i++) {
    const predicted = classify(classifier, itemVectors[i]);
    if (!testItems[i].tags.includes(predicted)) {
      tagMistakes.push(`  ${predicted} (expected ${testItems[i].tags.join(" or ")}): ${testItems[i].text}`);
    }
  }
  const correctTags = testItems.length - tagMistakes.length;
  console.log(`Tags: ${correctTags}/${testItems.length} correct (${percent(correctTags, testItems.length)}).`);
  if (showDetails) {
    console.log(tagMistakes.join("\n"));
  }

  // Story pairs: two texts are joined if their similarity reaches SAME_STORY_SIMILARITY.
  const vectorsA = await embed(testPairs.map((pair) => pair.a));
  const vectorsB = await embed(testPairs.map((pair) => pair.b));
  let sameCount = 0;
  let sameFound = 0;
  let differentCount = 0;
  let differentJoined = 0;
  const pairMistakes = [];
  for (let i = 0; i < testPairs.length; i++) {
    const similarity = cosine(vectorsA[i], vectorsB[i]);
    const joined = similarity >= SAME_STORY_SIMILARITY;
    if (testPairs[i].sameStory) {
      sameCount++;
      if (joined) {
        sameFound++;
      }
    } else {
      differentCount++;
      if (joined) {
        differentJoined++;
      }
    }
    if (joined !== testPairs[i].sameStory) {
      const kind = testPairs[i].sameStory ? "missed same story" : "joined different stories";
      pairMistakes.push(`  ${kind} (${similarity.toFixed(2)}): ${testPairs[i].a} <> ${testPairs[i].b}`);
    }
  }
  console.log(
    `Story pairs at similarity ${SAME_STORY_SIMILARITY}: found ${sameFound}/${sameCount} same stories, ` +
      `wrongly joined ${differentJoined}/${differentCount} different stories.`
  );
  if (showDetails) {
    console.log(pairMistakes.join("\n"));
  }
}

main().catch((error) => {
  console.error(`Evaluation failed: ${error.message}`);
  process.exit(1);
});
