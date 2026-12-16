// Reads public GitHub data for the configured user and saves it to
// profile/data/github.json. Without GITHUB_TOKEN it prints a notice and
// exits 0, so the renderer falls back to sample data.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const QUERY = `
query ($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    followers { totalCount }
    repositories(ownerAffiliations: OWNER, isFork: false, first: 100) {
      totalCount
      nodes {
        name
        stargazerCount
        primaryLanguage { name }
        languages(first: 12, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name } }
        }
      }
    }
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays { date contributionCount }
        }
      }
    }
  }
}`;

function streaks(days) {
  let longest = { days: 0, start: null, end: null };
  let run = 0;
  let runStart = null;

  for (const day of days) {
    if (day.count > 0) {
      run += 1;
      runStart ??= day.date;
      if (run > longest.days) longest = { days: run, start: runStart, end: day.date };
    } else {
      run = 0;
      runStart = null;
    }
  }

  // Today may still be empty; a gap of one day does not break the current run.
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i -= 1;
  const end = i >= 0 ? days[i].date : null;
  let current = 0;
  while (i >= 0 && days[i].count > 0) {
    current += 1;
    i -= 1;
  }
  const start = current > 0 ? days[i + 1].date : null;

  return { current: { days: current, start, end }, longest };
}

async function main() {
  const token = process.env.GITHUB_TOKEN;
  const config = JSON.parse(await readFile(path.join(HERE, 'config.json'), 'utf8'));

  if (!token) {
    console.log('No GITHUB_TOKEN set — skipping the fetch. Cards will use sample data.');
    return;
  }

  const to = new Date();
  const from = new Date(to.getTime() - 365 * 24 * 60 * 60 * 1000);

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': `${config.username}-profile-cards`,
    },
    body: JSON.stringify({
      query: QUERY,
      variables: { login: config.username, from: from.toISOString(), to: to.toISOString() },
    }),
  });

  if (!res.ok) throw new Error(`GitHub API returned ${res.status} ${res.statusText}`);

  const payload = await res.json();
  if (payload.errors?.length) throw new Error(payload.errors.map((e) => e.message).join('; '));
  const user = payload.data?.user;
  if (!user) throw new Error(`No user found for login "${config.username}"`);

  const repos = user.repositories.nodes ?? [];
  const languages = new Map();
  for (const repo of repos) {
    for (const edge of repo.languages?.edges ?? []) {
      const name = edge.node.name;
      languages.set(name, (languages.get(name) ?? 0) + edge.size);
    }
  }

  const weeks = (user.contributionsCollection.contributionCalendar.weeks ?? []).map((week) =>
    week.contributionDays.map((day) => ({ date: day.date, count: day.contributionCount })),
  );
  const days = weeks.flat();

  const data = {
    fetchedAt: new Date().toISOString(),
    login: config.username,
    followers: user.followers.totalCount,
    repoCount: user.repositories.totalCount,
    stars: repos.reduce((sum, repo) => sum + repo.stargazerCount, 0),
    commits: user.contributionsCollection.totalCommitContributions,
    pullRequests: user.contributionsCollection.totalPullRequestContributions,
    issues: user.contributionsCollection.totalIssueContributions,
    totalContributions: user.contributionsCollection.contributionCalendar.totalContributions,
    languages: [...languages.entries()]
      .map(([name, size]) => ({ name, size }))
      .sort((a, b) => b.size - a.size),
    repos: repos.map((repo) => ({
      name: repo.name,
      stars: repo.stargazerCount,
      language: repo.primaryLanguage?.name ?? null,
    })),
    calendar: { weeks },
    streaks: streaks(days),
  };

  await mkdir(path.join(HERE, 'data'), { recursive: true });
  await writeFile(path.join(HERE, 'data', 'github.json'), `${JSON.stringify(data, null, 2)}\n`);

  console.log(
    `Fetched ${data.totalContributions} contributions, ${data.repoCount} repos, ` +
      `${data.languages.length} languages → profile/data/github.json`,
  );
}

main().catch((error) => {
  console.error(`fetch failed: ${error.message}`);
  process.exit(1);
});
