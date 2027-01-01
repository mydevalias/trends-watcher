# Trends Watcher

A static page that shows what is trending right now. There is no backend:
a scheduled GitHub Action runs `scripts/fetch-trends.js` and
`scripts/analyze-trends.js` every 30 minutes, commits the result to
`data/trends.json`, and GitHub Pages serves the site.

Sources (no API keys; only the SEC list needs a contact email, see below):

| Section | Source |
| --- | --- |
| Google Trends | `trends.google.com/trending/rss?geo=US` (10 items per country) |
| In multiple places | The same story found in 2 or more different sources (see "Tags, story groups and new topics"), in two sections: general and technology |
| Google Trends, last 6 hours | Google Trends titles ranked by how many runs in the last 6 hours included them |
| Google News | Top stories RSS for the US edition, the World section and the Business section |
| Wikipedia | Wikimedia top articles for en.wikipedia, yesterday (UTC) |
| Hacker News | `hn.algolia.com` front page |
| Show HN | Hacker News "Show HN" posts from the last 3 days with more than 5 points (Algolia API) |
| Techmeme | Techmeme RSS feed (about 15 headlines) |
| Lobsters | `lobste.rs/hottest.json` |
| dev.to | Top articles of the last day (`dev.to/api/articles?top=1`) |
| GitHub Trending | `github.com/trending` (today). There is no API, so the page's HTML is read; if GitHub changes the layout, this source fails and keeps its previous list |
| GitHub | Most-starred repos created in the last 7 days (search API) |
| CISA | The 20 most recently added entries in CISA's Known Exploited Vulnerabilities catalog, linked to NVD |
| Polymarket | Prediction-market events with the most money traded in the last 24 hours (`gamma-api.polymarket.com`), with the odds of the most traded question in each. The response is several MB. Polymarket is blocked in some countries (Romania, for example), so it may fail on a local run there; it works from GitHub's servers |
| Reddit stocks | Tickers mentioned most on Reddit stock forums in the last 24 hours, with the count from the day before (ApeWisdom API) |
| Stock gainers and losers | Yahoo Finance's "day gainers" and "day losers" screeners for US stocks. Unofficial and undocumented, so it may stop working |
| CNBC, MarketWatch | Top news RSS feeds |
| SEC | The latest 8-K filings (major company events) from the SEC's EDGAR feed. Needs `SEC_CONTACT_EMAIL`, see "SEC filings" below |
| Bluesky | Trending topics (unofficial endpoint, may change) |
| Mastodon | Trending hashtags on mastodon.social |
| CoinGecko | Trending coins |
| App Store | Apple top free apps, US |
| AI | Google News search for "AI" (last day), Hacker News stories mentioning AI (last 24 hours, over 20 points), Hugging Face trending models, Spaces and daily papers, plus AI keyword matches in all the other lists |

The titles from each run are kept for 6 hours in the `history` field of
`data/trends.json`. If a source fails, its previous data is kept and the page shows its age.
A list is marked "Outdated" after 6 hours (48 hours for Wikipedia).
Each list shows its first 10 items, with a button for the rest.

## Tags, story groups and new topics

`scripts/analyze-trends.js` runs a small sentence-embedding model,
`Xenova/all-MiniLM-L6-v2` (about 23 MB), on the CPU with transformers.js.
The model and the classifier are in `scripts/text-model.js`. A run takes a few
seconds. It:

- **tags** every item with a topic from `tags.json`, or "Other". A small
  classifier is trained on every run from the `examples` in `tags.json` and the
  hand-labeled items in `analysis/training-items.json`. CoinGecko is always
  tagged Crypto, CISA is always tagged Technology, the Hugging Face lists
  are always tagged AI, and the stock lists and SEC filings are always tagged
  Business & markets.
- **groups** items about the same story. Groups that span 2 or more sources
  (for example Google Trends, Google News and Bluesky) are shown in
  "In multiple places", most sources first. A story goes in the technology
  section when it is tagged Technology or AI, or when all of its sources are
  tech sources (Hacker News, Techmeme, Lobsters, GitHub, dev.to).
- **marks new topics**: a news-like item (Google Trends, Google News,
  Wikipedia, Hacker News, Bluesky, Techmeme, Lobsters, GitHub Trending, dev.to,
  Polymarket, CNBC, MarketWatch) gets a "New" badge when nothing with the
  same title or a similar text was seen in any run in the last 6 hours. These
  recent topics are kept in the `recentTopics` field of `data/trends.json`.
  Nothing is marked on the first run, because there is nothing to compare with.

If the analysis fails, the fetched data is still committed without tags.

Tags are approximate. Short items with little text, like a trending search
"npr", a hashtag or an app name, are the most often wrong.

### Measuring changes

`analysis/` holds a hand-labeled test set, separate from the training items:
`test-items.json` (items with every tag that is a fair answer) and
`test-pairs.json` (pairs of texts that are, or are not, the same story).
After changing the model, `tags.json` or the training items, run:

```sh
node scripts/evaluate-analysis.js            # scores
node scripts/evaluate-analysis.js --details  # also lists every mistake
```

With the current model: 99/117 tags correct (84.6%); 35/39 same-story pairs
found and 3/29 different stories wrongly joined.

### Adding a tag

Add an entry to `tags.json`:

```json
{
  "id": "food",
  "label": "Food",
  "color": "#fde2e4",
  "examples": ["restaurant opening", "recipe and cooking", "food prices"]
}
```

- `color` should be a light pastel color: tag text is always dark.
- `examples` are short phrases describing the topic. More varied examples
  give better tags. Labeled items in `analysis/training-items.json`
  (`{"text": "...", "tag": "food"}`) help even more.
- The page picks up new tags right away. Items get the new tag at the next
  workflow run.

## Run locally

Requires Node.js 22 or newer.

```sh
npm ci
node scripts/fetch-trends.js
node scripts/analyze-trends.js
python3 -m http.server 8000
```

Then open http://localhost:8000/.

## SEC filings

The SEC blocks automated requests unless the User-Agent includes a contact
email. To turn on the SEC list, add a repository secret named
`SEC_CONTACT_EMAIL` (**Settings → Secrets and variables → Actions → New
repository secret**) with an email address the SEC can use to reach you.
It is sent only to sec.gov. Without it, only the SEC list fails; the rest
of the page works. For a local run: `SEC_CONTACT_EMAIL=you@example.com node scripts/fetch-trends.js`.

## Enable GitHub Pages

1. Push the repository to GitHub.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
4. The site will be at `https://<username>.github.io/<repo-name>/`.

## Run the workflow manually

1. Go to the **Actions** tab and select **Update trends**.
2. Click **Run workflow** and choose `main`.

The workflow commits `data/trends.json` only when it changed. It also runs
on its own at minutes 17 and 47 of every hour. GitHub may delay or skip
scheduled runs when it is busy.

## Adding countries or languages later

- Google Trends: add country codes to `GOOGLE_TRENDS_COUNTRIES` in
  `scripts/fetch-trends.js`. With 2 or more countries, the page shows a
  country selector and a "Trending in several countries" section.
- Wikipedia: add an entry to `WIKIPEDIA_LANGUAGES`. Each language has its
  own main page title and special-page prefix. These were checked against
  the live API:

  | Language | Main page | Special prefix |
  | --- | --- | --- |
  | de | `Wikipedia:Hauptseite` | `Spezial:` |
  | fr | `Wikipédia:Accueil_principal` | `Spécial:` |
  | es | `Wikipedia:Portada` | `Especial:` |
  | ja | `メインページ` | `特別:` |
  | ro | `Pagina_principală` | `Special:` |

Google Trends has no worldwide RSS feed: without a `geo` value it returns
the feed for the caller's own location.

YouTube is not included: its trending list needs a YouTube Data API key,
and there is no public feed for it.
