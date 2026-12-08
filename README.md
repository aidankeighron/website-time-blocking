# Website Time Blocking

A browser extension designed to bring intentionality to your browsing habits. Instead of hard blocking websites, it interrupts your visit to distracting sites, requiring you to set a specific time or content limit before proceeding.

## Features

- **Intention Prompt**: Intercepts visits to configured sites (e.g., Instagram, Reddit) and asks for session details.
- **Session Types**:
    - **Time Duration**: Set a timer (in minutes) for how long you want to browse.
    - **Video Count**: Limit usage by the number of videos watched (YouTube support).
- **Enforced Breaks**: Once a session ends, a cooldown period prevents immediate re-entry, helping break the loop of compulsive checking.
- **Reminders**: Write your own reminders in Settings. The intervention screen shows a different one each visit, with tags like `{site}`, `{visits}`, `{time}` and `{day}` filled in live. Off by default.
- **Scheduled Limits**: Cap or fully block target sites on chosen days and times, or all day. Each limit can cover all your sites or just some, and can cap time, count (such as YouTube videos) or both, whichever runs out first. Limits can depend on your Half Full tasks, where the most specific matching pattern wins.
- **Morning Blocking**: After your first browsing of the day, all target sites stay blocked for a set number of minutes (default 30), or until a set time (default 11:00 AM), whichever comes first. Browsing before 4 AM counts as the night before. Off by default.
- **Always Blocked switch**: Per site, choose whether each visit asks for a session or the site is free and only blocked by your time limits. Global rules can force this on or off for every site.
- **Link Bypass**: On supported sites (YouTube, Reddit, Instagram and more), opening a specific post or video from a link skips the prompt while homepages still ask. Off by default.
- **Emergency Override**: Works on every block screen, including time limits, morning blocking, short-form blocks and cooldowns. One of two kinds: a few emergency passes a week (default 2 × 5 minutes, resets Monday), or the classic quick Extend (N seconds, unlimited). Off by default for new installs; existing Extend settings carry over.
- **Block Short-Form Content**: Outright blocks for YouTube Shorts, Instagram Reels, Facebook Reels and TikTok, whether or not the site is a target site, and hides their links and shelves on the page so they never tempt you.
- **Tabbed Settings**: Sites, Configuration, Time Limits, Shorts and Bypass tabs, with Half Full sign-in at the top of Time Limits.
- **Close Tab**: Every block screen has a quiet Close Tab button, usable even while the input delay counts down.
- **Customizable**: Manage your own list of target sites and configure a single cooldown via the settings page.

## Installation

### Chrome / Edge / Brave

1. Clone or download this repository.
2. Open your browser's extensions page (e.g., `chrome://extensions`).
3. Enable **Developer mode** (usually a toggle in the top right).
4. Click **Load unpacked**.
5. Select the folder containing `manifest.json`.

### Firefox

1. Clone or download this repository.
2. Type `about:debugging` in the address bar.
3. Click **This Firefox** in the sidebar.
4. Click **Load Temporary Add-on...**.
5. Select the `manifest-firefox.json` file from the project directory.

## Usage

1. Click the extension icon to access **Settings**.
2. Add the websites you want to manage (e.g., `twitter.com`).
3. When you visit a saved site, you will be redirected to an intervention screen.
4. Choose your session type (Time or Count) and set your limit to access the site.
