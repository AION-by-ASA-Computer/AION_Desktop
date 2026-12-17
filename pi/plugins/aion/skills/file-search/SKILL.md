---
name: file-search
description: Find files by name or find text inside files in a folder, with find and grep, then read only the relevant matches. Use when the user asks where something is, which files mention something, or to look through a folder.
---

# Searching files

Narrow down before reading: the goal is a short list of right files, not a long list of every match.

1. **Fix the scope.** Use the folder the user named, or the chat's workspace folder. Never search from `/` or the home folder unless asked.
2. **By name.** `find <folder> -type f -iname '*<part>*'`. Add `-not -path '*/node_modules/*' -not -path '*/.git/*'` to skip noise, and `-mtime -7` when the user says "recent".
3. **By content.** `grep -rn -i --include='<pattern>' '<text>' <folder>`. Use `-l` first to list only the file names when there may be many matches, then look at the few best ones with `-n -C 2`. Use `-F` for text with special characters.
4. **Too many results?** Make the search more precise (more specific words, a file type, a subfolder) instead of reading all of them. Too few? Try other spellings, plural forms, or part of the word.
5. **Read what matters.** `read` the matching files around the matching lines only, using an offset and a limit.
6. **Report.** Give the paths (one per line), one line each on why it matches, and the line number when quoting. If nothing was found, say which folders and words you tried.

This skill only reads: it never deletes, moves or edits the files it finds.
