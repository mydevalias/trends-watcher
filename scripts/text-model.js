// The embedding model and the topic classifier, shared by analyze-trends.js
// (which tags the real data) and evaluate-analysis.js (which measures how well
// it works on the hand-labeled test set in analysis/).

import { fileURLToPath } from "node:url";
import { pipeline, env } from "@huggingface/transformers";

// A small sentence-embedding model (6 layers, 384 dimensions). On the test set it tagged
// and grouped better than the 3-layer paraphrase-MiniLM-L3-v2, for about 0.4 s more per run.
export const MODEL_NAME = "Xenova/all-MiniLM-L6-v2";

// Cosine similarity at which two texts count as the same story. Chosen with analysis/test-pairs.json.
export const SAME_STORY_SIMILARITY = 0.65;

// Cache the downloaded model in the repository folder (ignored by git, cached in the workflow).
env.cacheDir = fileURLToPath(new URL("../.model-cache/", import.meta.url));

// Returns a function that turns a list of texts into normalized vectors.
export async function loadEmbedder() {
  const extractor = await pipeline("feature-extraction", MODEL_NAME, { dtype: "q8" });
  return async function embed(texts) {
    const output = await extractor(texts, { pooling: "mean", normalize: true });
    return output.tolist();
  };
}

// The model returns normalized vectors, so the dot product is the cosine similarity.
export function cosine(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

export function normalize(vector) {
  let length = 0;
  for (const value of vector) {
    length += value * value;
  }
  length = Math.sqrt(length) || 1;
  return vector.map((value) => value / length);
}

// ---------- Topic classifier ----------

// A linear classifier (softmax regression) on top of the embeddings, trained on every
// run from the example phrases in tags.json and the labeled items in
// analysis/training-items.json. Training takes about a second, so no weights are stored:
// editing those two files is all it takes to change the tagging.
const TRAINING_EPOCHS = 200;
const LEARNING_RATE = 0.1;
const WEIGHT_DECAY = 0.0001;

function classScores(classifier, vector) {
  const scores = [];
  for (let k = 0; k < classifier.weights.length; k++) {
    scores.push(cosine(vector, classifier.weights[k]) + classifier.biases[k]);
  }
  return scores;
}

function softmax(scores) {
  const highest = Math.max(...scores);
  const exponentials = scores.map((score) => Math.exp(score - highest));
  const total = exponentials.reduce((sum, value) => sum + value, 0);
  return exponentials.map((value) => value / total);
}

export async function trainTagClassifier(embed, tagConfig, trainingItems) {
  const tagIds = tagConfig.tags.map((tag) => tag.id);
  tagIds.push(tagConfig.fallback.id);

  const texts = [];
  const answers = [];
  for (const tag of tagConfig.tags) {
    for (const example of tag.examples) {
      texts.push(example);
      answers.push(tagIds.indexOf(tag.id));
    }
  }
  for (const item of trainingItems) {
    const index = tagIds.indexOf(item.tag);
    if (index === -1) {
      throw new Error(`Unknown tag "${item.tag}" in analysis/training-items.json: "${item.text}"`);
    }
    texts.push(item.text);
    answers.push(index);
  }

  const vectors = await embed(texts);
  const dimensions = vectors[0].length;
  const classifier = {
    tagIds: tagIds,
    weights: tagIds.map(() => new Array(dimensions).fill(0)),
    biases: tagIds.map(() => 0),
  };

  // Plain stochastic gradient descent. Same data and order every run, so the result is the same too.
  for (let epoch = 0; epoch < TRAINING_EPOCHS; epoch++) {
    for (let n = 0; n < vectors.length; n++) {
      const probabilities = softmax(classScores(classifier, vectors[n]));
      for (let k = 0; k < tagIds.length; k++) {
        const error = probabilities[k] - (answers[n] === k ? 1 : 0);
        const weights = classifier.weights[k];
        for (let d = 0; d < dimensions; d++) {
          weights[d] -= LEARNING_RATE * (error * vectors[n][d] + WEIGHT_DECAY * weights[d]);
        }
        classifier.biases[k] -= LEARNING_RATE * error;
      }
    }
  }
  return classifier;
}

export function classify(classifier, vector) {
  const scores = classScores(classifier, vector);
  let best = 0;
  for (let k = 1; k < scores.length; k++) {
    if (scores[k] > scores[best]) {
      best = k;
    }
  }
  return classifier.tagIds[best];
}
