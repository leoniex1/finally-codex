FROM mcr.microsoft.com/playwright:v1.54.2-noble
WORKDIR /tests
COPY package.json package-lock.json* ./
RUN npm install
COPY . .
CMD ["npx", "playwright", "test"]
