(() => {
        const readPreference = (key) => {
          try { return localStorage.getItem(key); } catch { return null; }
        };
        const storedThemeValue = readPreference("stocks-assistant-theme");
        const storedTheme = ["system", "dark", "light"].includes(storedThemeValue) ? storedThemeValue : "system";
        const resolvedTheme = storedTheme === "system"
          ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
          : storedTheme;
        const storedMarketScheme = readPreference("stocks-assistant-color-scheme");
        const marketScheme = storedMarketScheme === "cn" ? "cn" : "intl";
        const storedThemeColor = readPreference("stocks-assistant-theme-color");
        const themeColor = ["blue", "violet", "teal", "green", "orange", "rose"].includes(storedThemeColor) ? storedThemeColor : "blue";
        document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
        document.documentElement.dataset.theme = resolvedTheme;
        document.documentElement.style.colorScheme = resolvedTheme;
        document.documentElement.dataset.colorScheme = marketScheme;
        document.documentElement.dataset.themeColor = themeColor;
      })();
