# For agents and people who work on this editor

Before you design, build, change or document a flow, or change how the editor shows or checks one, read
[How to build and document a flow](https://github.com/Tam-ma/tamma/blob/main/docs/guides/flows.md).

- What the editor does and how to run it: [README.md](README.md). Its design: [docs/DESIGN.md](docs/DESIGN.md).
- This repository is public. Never put a real flow, prompt or page link in code, fixtures, screenshots, recorded runs, pull requests or logs; make examples up.

## Reviews and documentation

- Every change gets three independent reviews: Astra (Codex, `gpt-6.3-astra`), GLM (OpenCode, `opencode-go/glm-5.4` for code, `opencode-go/glm-5.3` for flows and documentation) and Kimi (OpenCode, `opencode-go/kimi-k3.1-pro`). None of them sees the others' findings or the author's opinion first. These rules hold for every Tamma app. A commit that holds code and also flows or documentation is reviewed by GLM 5.4.
- All three reviews exist for the exact commit being merged, and none has an open serious finding. A missing, broken-off or refused review counts as not passed. Nothing is merged until all three reviews are finished and passed.
- Before the editor opens a pull request it asks one model for a review; a person can go on without one by giving a reason, and the pull request then merges by itself once the checks are green. Until the editor waits for all three reviews, nobody uses Publish: a flow change is opened and merged as a normal pull request.
- Each finding is checked, then fixed or answered with a reason. There is no fixed number of rounds.
- If a model is unavailable, at its limit or refuses, say which review is missing and ask. Never replace a model, and never reword the request to get around a refusal.
- The one who made a change never accepts it. A review isn't the owner's approval.
- Write documentation with OpenCode, model `opencode-go/glm-5.3`. Kimi and the agent that ordered it check it.
- OpenCode doesn't ask before it acts. Run it only on a frozen copy or a throwaway folder without `.git`. No push, no credentials, no server, for documentation too. End only the process you started.
- Reviews are read-only. A reviewer without a shell can't run commands. The agent that orders a review runs what the repository asks for first and puts the result in the request.

## Your own choices

- When you decide something the owner didn't decide, write it in the maintainers' private list of own choices: what was chosen, the other options, why, how hard it is to change later, and that it is open for the owner.
- Send new entries with the finished work. Never put that list in this repository.
