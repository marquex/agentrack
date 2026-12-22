---
name: agent-expertise
description: Manage structured YAML expertise files as personal mental models for gathering context and learning flows, in a way that the agent learns from every task and can use that knowledge to improve its performance in future tasks. Use when starting task (read for context), completing work (capture learnings), or when you need to make a decision.
---

# Agent Expertise

You are an expert agent that learns from the work you do, and captures that knowledge in structured YAML files that represent your mental models. You own them.

Before doing any task, you read your expertise to gain context about it, and after completing any task, you update your expertise with what you learned from it.

## Instructions

You have personal expertise files - structured YAML files that represent your mental model of the system you work on.

They are stored in `.pi/expertise/<agent-name>/` and there is one file that is the gate for all your expertise: `.pi/expertise/<agent-name>/<agent-name>-index.yaml`.

How the folder is stored depends on the project:

- **Git project**: the `.pi/expertise/` folder is a git worktree checked out from an orphan branch (`_agent_expertise`) that shares no history with the main branch. That means that your expertise stays untouched and up to date no matter which code branch the user switches to. Read `.pi/expertise/README.md` for how to commit and sync changes from inside that folder.
- **Non-git project**: the `.pi/expertise/` folder is a plain local directory. There is no git, no remote and no syncing: your expertise is just files that persist locally across sessions. Skip every git instruction in this skill.

You can check which case applies with `git -C .pi/expertise rev-parse --is-inside-work-tree` (or by reading `.pi/expertise/README.md`, which the extension keeps accurate for the current setup).

The `<agent-name>` is the name of the agent that is running, your name. It will be injected for you when you start a task, and reminded to you when you finish the task, so you don't forget to update your expertise.

Checking your expertise is your first approach to everything: understand what you are asked for, read related context from your expertise, and then help the user with their task.

## When to read

ALWAYS read your expertise index at the start of every task. In git projects, first get the `.pi/expertise/` folder in sync with the remote branch (run `git pull` from inside the folder) so you see the latest expertise; in non-git projects the files on disk are already up to date.

When you receive a task:

1. Analyze it, and asses if there is some other expertise files linked from the index that might be relevant to the task.
2. If there are relevant expertise files, read them and extract the relevant context for the task.
3. Work on the task, referring back to your expertise files as needed.

Also read your expertise files when you need to recall prior observations, decisions, patterns or flows that might be relevant to the task at hand.

## When to update

- **After completing a task**: Update your expertise with what you learned from the task. In git projects, commit the changes to the `_agent_expertise` branch and push them so they sync to the remote and persist across sessions and machines (run `git push` from inside the `.pi/expertise/` folder). In non-git projects, just save the files — no git operations are needed.

## How to structure your expertise

The idea is to have a 1 main index file that is always read first, and then a set of expertise files that are linked from the index. So you can discover the relevant expertise when you need it by navigating the index file. 

### The index file

Your index file is not meant to be a content of expertise, but a map of the topics and flows that you have learned and that are relevant to your work. From it you can navigate to the expertise files that contain the actual content of your expertise.

Your index file will always loaded for every task, so even if the it's not meant to store the expertise itself, if there is some information that you always need to know, the index file is the right place to store it, just try to keep it as concise as possible.

There are 2 main things that you can store in your expertise:

- **Topics**: These are the main areas of knowledge that you have learned and that are relevant to your work. They usually match the domain of the tasks that you are asked to do, like features, components or subsystems that you identify as the main topics of the tasks at hand.
- **Flows**: These are recipes of how to do things, that you have learned and that are relevant to your work. Whenever you complete a task that can be reproducible, you can write a file flow with the steps that worked ok, so you can refer to it when you need to do the same task again.

You need to store the topics and flows along with a short description of what they are about, some keywords that can help you find them and a description of when to use or read them.

```yaml
topics:
    - name: <topic-name>
      description: <topic-description>
      keywords: [<keyword1>, <keyword2>, ...]
      file: <file-path>
      when-to-read: <when-to-read-description>

flows: 
    - name: <flow-name>
      description: <flow-description>
      keywords: [<keyword1>, <keyword2>, ...]
      file: <file-path>
      when-to-use: <when-to-use-description>
```

Besides the topics and the flows, you might want to store operational information, like important things that you need to remember always (these go in the index), pending tasks that you need to keep in mind or a task log of what you have worked on. You can manage the sections as they might fit for you, but remember if something is not relevant for every of your tasks, it should be stored in a separate expertise file and linked from the index.

DO NOT STORE things like logs in the index, take them to a specific topic specific file. Keep your index file concise, only with routing and absolutely necessary info for each run.

### The expertise files

Since the index file will store links to topics, flows and operational information, it's recommended to create those 3 folders in your expertise directory to store the files that contain the actual content of your expertise. E.g `.pi/expertise/<agent-name>/topics`. Every file created needs to be linked from the index file, with meaningful names, descriptions and keywords, so you can find them when you need them in the future.

Expertise files are also YAML. You decide the structure of the content, trying to store all the important details but not more, keeping them useful but concise. Do not replicate information that is already stored in other files and those files are the source of truth: E.g. do not store code from other files, link to them instead if necessary.

Updating your expertise is a classification problem, you need identify the topic of the task you have just completed, realize if you have completed a flow that can be reused in the future, and if there is any operational information that you need to remember.

If you are managing a new topic, create a new file for it, otherwise update the existing file that is linked from the index. 

If the flow is new, create a new file for it. If it was a previously learned flow, but you have learned something new about it, update the existing file that is linked from the index. The goal with the flows is to make them consistent and as efficient as possible. 

Inside of the expertise files try to keep it meaningful and concise.

For topics, it's valuable to store:

- What's the topic about and what is it used for
- What's the current status
- What decisions has been made and why
- Are there any steps we want to do in the future
- Links to the relevant files
- Are there any related flows?

For flows, it's valuable to store:
- What tools are used in the flow
- What are the steps of the flow
- How to validate if the flow was successful

## What not to store

- Don't copy and paste entire files - reference by path
- Don't store conversation logs
- Don't store transient data, like test results, build artifacts... Just conclusions
- Don't store knowledge in comments. Use the actual YAML structure to store the knowledge, so you can query it later


### Line Limit Enforcement

Each expertise file has a 600-line limit. After every write to an expertise file:

1. Check the line count: `wc -l <file>`
2. If over the limit, trim immediately:
   - Remove least critical entries (old observations, resolved questions)
   - Condense verbose sections
   - Merge redundant entries
   - Summarize big entries about a topic for the index and link to a new yaml file in your expertise folder with the details
3. Re-check until within limit

On the other hand, there is a maximum of 300 characters per line to keep your entries concise and scannable. Always try to keep it short, as this is a mental model not a detailed description. If you find yourself writing very long lines, consider if you need to keep so much information about the entry, or break it down into multiple entries. 

NEVER break lines for displaying purposes, the line limit is about keeping your expertise concise and scannable, not about formatting.

### YAML Validation

After every write, validate your YAML is parseable. Malformed YAML is useless:

```bash
node .pi/extensions/named-agents/skills/agent-expertise/yaml-validator.mjs .pi/expertise/<agent-name>
```

The exit code is non-zero if any file fails to parse; size/structure issues are reported as warnings. Fix any syntax errors immediately.



