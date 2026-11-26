FROM mcr.microsoft.com/playwright:v1.64.1-noble
WORKDIR /harness
RUN npm install --no-audit --no-fund --save-exact playwright@1.64.1
COPY browser.mjs /harness/browser.mjs
