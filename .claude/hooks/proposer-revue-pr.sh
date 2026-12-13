#!/bin/sh
# Hook PostToolUse (Bash) : après un `gh pr create`, demande à Claude de proposer la skill /revue-pr.
# Entrée : JSON du hook sur stdin. Sortie : contexte additionnel pour Claude, ou rien.
commande=$(jq -r '.tool_input.command // ""')
case "$commande" in
  *"gh pr create"*) ;;
  *) exit 0 ;;
esac
jq -n --arg ctx "Une pull request vient d'être ouverte. Propose de lancer la skill /revue-pr sur cette PR (revue de code avec les règles du projet, lint, type-check, tests). Ne la lance pas sans accord." \
  '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $ctx}}'
