# Manual accessibility test script (A11Y-12)

Automated checks (axe, Playwright keyboard runs, ARIA snapshots; see `a11y-baseline.md`) cannot show how a screen reader actually speaks the UI. This script is for a human tester with real assistive technology. Expected announcements are written from the markup in `src/`. Screen readers word things slightly differently, so judge the content (name, role, state), not the exact phrasing.

Record outcomes in the results template at the bottom (copy it to `docs/audit/a11y-manual-results-<date>.md`). File every blocker as a GitHub issue labelled `accessibility`, and link it in the results.

## 1. Combinations to run

| ID | Screen reader | Browser | OS |
|---|---|---|---|
| VO-SAF | VoiceOver | Safari | macOS (optionally iOS) |
| NVDA-FF | NVDA | Firefox | Windows |
| NVDA-CH | NVDA (optional) | Chrome | Windows |

Display modes (run journeys J1-J6 in at least one reader first, then the display checks D1-D4 on the same pages):

- **D1 Forced colours:** Windows Settings > Accessibility > Contrast themes (Aquatic and Desert), in Firefox and Edge/Chrome.
- **D2 Zoom:** 200% and 400% browser zoom on a 1280px-wide window (equivalent to 320 CSS px). No horizontal scroll for page content, nothing clipped or overlapped, bottom nav not covering focused elements.
- **D3 Text spacing:** apply the WCAG 1.4.12 bookmarklet or extension (line height 1.5, paragraph spacing 2x, letter spacing 0.12em, word spacing 0.16em). No loss of content or function.
- **D4 Themes and motion:** the day/night toggle (both themes) and the OS "reduce motion" setting.

## 2. Setup

1. Run the app (`npm run build && npm start`, or the staging URL) with seed data. Seed accounts such as `ana@demo` own a project (`studypilot`) and an organization (`nova-labs`); see `docs/audit/a11y/a11y-auth.setup.ts`.
2. For signup, use a new throwaway address. Read the verification mail at `/dev/mailbox` when mail is in dev mode.
3. Use a fresh browser profile with no extensions that alter focus or colour (except for D3).
4. Screen reader basics: VoiceOver rotor (Headings, Landmarks, Form controls, Links); NVDA browse mode and the Elements List (NVDA+F7). Turn the speech viewer on so quotes can be copied into the results.
5. Test with the keyboard only (no mouse). For each step note where focus lands, whether it is visible, and what is announced.

## 3. Global checks (every page you visit)

- G1 The page `<title>` is announced on load and describes the page.
- G2 The first Tab stop is "Skip to content" (visible on focus). Activating it moves focus into `<main id="main">` and reading continues from there.
- G3 The landmarks list has one main and labelled navigation regions, with no duplicates lacking distinct names.
- G4 Exactly one level-1 heading, and heading levels do not skip confusingly.
- G5 Every control has a name and a role. Icon-only buttons are not read as just "button" or as a file name.
- G6 Focus is always visible and never hidden behind the fixed bottom nav (narrow viewport) or a sticky header.
- G7 After an in-place action (submit, like, dialog close), focus does not silently drop to the top of the page. Record where it goes. (The baseline found this on most actions.)
- G8 Toasts: every toast, including errors, is a polite `role="status"` live region (no `role="alert"`). Success toasts should be spoken without moving focus. For an error toast (for example a failed action), check it is announced promptly and not lost behind other speech. If it is not, record a finding.

## 4. Journeys

Each step lists the action, then the expected announcement or result.

### J1 Sign up and verify (`/signup`, `/verify-email`, `/profile/edit` welcome)

1. Open `/signup`. Expect title "Create your account" and h1 "Join BeeHub". Focus starts in the Name field (autofocus): "Name, edit text, required".
2. Tab to Email ("Email, edit text, required") and Password ("Password, secure edit text, required"). The hint "At least 10 characters. A short sentence works well." is read as the description.
3. Submit empty or invalid. The error is announced (alert, or via the field description with "invalid entry") and focus goes to the first invalid field or an error summary. Record actual behaviour.
4. Tab to the "Terms" and "Privacy Policy" links. They open in a new tab. Check whether the link text conveys that, and note any gap.
5. Submit valid data. The button reads "Creating account…" (busy or disabled) while pending. Expect a redirect with the new page title announced.
6. Verify the email with the link from `/dev/mailbox`. Expect a clear success or failure message on `/verify-email`, announced on load.
7. On "Set up your profile", every field has a label read with the control. The profile links editor announces added and removed rows.

### J2 Profile (`/u/<username>`, `/profile/edit`)

1. From the left rail mini card, activate the "Edit profile" link.
2. On the edit page (h1 "Edit profile"), change display name and headline, and save. Expect a success toast spoken and focus that stays logical.
3. Image upload (profile image field): the file input is named, selecting a file announces the change, and the preview has alt text or is hidden from assistive technology.
4. View another user's profile (for example `/u/diogo`). Reading order is name (h1), headline, skills, projects, posts. Avatars and covers are decorative or have meaningful alt text.
5. The Connect button reads "Connect with <name>". After activating it, the new state (pending, "Withdraw request?" confirmation) is announced and focus is not lost.
6. The stats links "Connections", "Followers" and "Following" read with their counts.

### J3 Feed (`/feed`)

1. Heading "Hive feed". The tabs "For you" and "Latest from your network" expose the current one (aria-current or selected). Verify it is spoken.
2. Move through posts with heading or article navigation. Each post reads author, time, body, then actions. Like reads "Like" and becomes "Unlike" (the change is announced). Comment reads "Comment" with its expanded state, and "Close comment box" when open.
3. "Post options" reads "Post options, button, collapsed, has menu". Open it with Enter or Space. The menu opens, arrows move between menu items, and Escape closes it and returns focus to the button.
4. When more posts load, new content is announced or focus lands on the first new item.
5. The empty state ("Your feed is quiet") reads as a heading plus text.

### J4 Create a post (composer on `/feed`)

1. Region "Create a post". The textarea is named "Post text".
2. Type `@` plus letters. The "Mention suggestions" listbox appears. Options should be announced as you arrow, and selecting one inserts the handle. Record whether a combobox pattern is exposed (the textarea is not marked as a combobox in markup, so note any gap).
3. Attach an image. The "Attached images" list shows each image with a "Remove image" button, and removal is announced.
4. The link field, "Post type" select and "Post as" select (when you manage a project or organization) each read with their labels.
5. Activate "Post". Expect a status toast, a cleared composer, and sensible focus (record where it ends up).
6. The separate "Share options" button (reads "Share options, button, collapsed, has menu", with the share count) opens a menu with "Share now" and "Share with your thoughts…". "Share with your thoughts…" opens a dialog titled "Share with your thoughts", named by that title. Focus moves inside, Tab stays contained, "Close" works, and Escape closes it and returns focus to the trigger.
7. "Post options" > "Report post" opens a dialog titled "Report". The reasons have labels, submitting announces the result, and closing returns focus to the trigger.

### J5 Apply to an opportunity (`/opportunities`, `/opportunities/<id>`)

1. On `/opportunities`, the filters (and the responsive filters toggle at narrow width) are labelled, and result count changes are announced.
2. On an opportunity, the h1 is the title and "Apply by <date>" is read as text (icon hidden).
3. The "Apply" section (heading) has these fields: "Why are you a good fit?" (required, hint read as description, minimum 20 characters), "Portfolio or relevant link" (optional is conveyed) and "Apply as" (Myself or an organization name, shown only when you manage organizations).
4. Submit with a 5 character message. The validation error is announced, tied to the field, and focus moves to it.
5. Submit valid data. The button reads "Sending…" while pending, then a confirmation is announced and the form is replaced or marked as sent. Record the focus location.
6. On `/applications`, the application status is readable as text, not only by colour or badge.

### J6 Message (`/messages`, `/messages/<id>`, `/notifications`)

1. On `/messages`, each conversation link name includes the other person and the unread state.
2. Open a conversation. The message list is labelled "Messages with <name>" and is a polite live region.
3. "Send" is disabled while the field is empty. Type a message and press Enter. After sending, the new message is spoken once (not the whole list again), the field clears and focus stays in the field.
4. Shift+Enter inserts a new line. The textarea has a screen-reader-only label "Message" (separate from the placeholder "Write a message… (Enter to send, Shift+Enter for a new line)"). Verify "Message, edit text" is read on focus.
5. When a second user sends a message (second browser), it is announced politely without stealing focus.
6. On `/notifications`, check that each item's accessible name distinguishes it from the others and conveys unread state. The baseline found every item named just "Open" or "Open (unread)"; record whether that still holds.

## 5. Display-mode checks (D1-D4)

Repeat on these pages: `/login`, `/signup`, `/feed`, `/u/<username>`, `/opportunities/<id>`, `/messages/<id>`, `/settings`.

| Check | Pass criteria |
|---|---|
| D1 Forced colours | All text readable. Borders and focus rings visible (not dependent on `box-shadow` only). Icons visible. Disabled and enabled controls distinguishable. The active nav item and the selected feed tab are distinguishable without colour. Unread badges visible. |
| D2 200% and 400% zoom | Single column reflow, no horizontal scroll (except content that needs it), no overlapping or clipped text. The composer and message input stay usable. The bottom nav does not cover the focused element. Menus and dialogs fit and scroll. |
| D3 Text spacing | No clipped or overlapping text in buttons, tabs, cards, nav or toasts. |
| D4 Theme and motion | Both day and night themes keep contrast. With reduced motion, nothing keeps spinning or sliding beyond a state change. |

## 6. Severity guide

- **Blocker:** a task in J1-J6 cannot be completed, or the user cannot tell what happened (no announcement, focus lost to the top of the page, a control with no name).
- **Major:** the task is possible but confusing or very slow.
- **Minor:** cosmetic or wording differences.

Fix all blockers before the public launch, and file each as its own issue.

## 7. Results template

Copy to `docs/audit/a11y-manual-results-<YYYY-MM-DD>.md`.

```
# Manual accessibility results

Tester:            Date:            Build/commit:
Environment: OS + version / Browser + version / Screen reader + version

## Summary
Journeys passed: _/6    Blockers: _    Major: _    Minor: _

## Results by combination (P = pass, F = fail, N/A, - = not run)

| Step | VO-SAF | NVDA-FF | NVDA-CH | Notes / issue link |
|---|---|---|---|---|
| G1-G8 global |  |  |  |  |
| J1 Sign up and verify |  |  |  |  |
| J2 Profile |  |  |  |  |
| J3 Feed |  |  |  |  |
| J4 Create a post |  |  |  |  |
| J5 Apply |  |  |  |  |
| J6 Message |  |  |  |  |

| Display check | Browser | Result | Notes / issue link |
|---|---|---|---|
| D1 Forced colours (Aquatic) |  |  |  |
| D1 Forced colours (Desert) |  |  |  |
| D2 200% zoom |  |  |  |
| D2 400% zoom |  |  |  |
| D3 Text spacing |  |  |  |
| D4 Night theme / reduced motion |  |  |  |

## Findings

| # | Journey/step | Severity | What was announced / seen | Expected | Issue |
|---|---|---|---|---|---|
|  |  |  |  |  |  |

## Sign-off
Blockers all filed: [ ]   Blockers fixed and retested: [ ]
```
