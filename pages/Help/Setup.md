---
categories: [Help]
---

Greenfield Wiki edits are saved straight into its GitHub repository. Editing switches on once two settings are added to the **greenfield-wiki** project in Vercel (**Settings → Environment Variables**):

| Name | Value |
|---|---|
| `WIKI_PASSWORD` | the password you'll log in with |
| `GITHUB_TOKEN` | a GitHub fine-grained token for the `greenfield-wiki` repository with **Contents: Read and write** |

After adding them, redeploy once (**Deployments → ⋯ → Redeploy**). Then use **Log in** at the top right.
