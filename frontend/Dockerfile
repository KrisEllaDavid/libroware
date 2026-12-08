FROM node:20-slim AS build

WORKDIR /app

COPY package.json ./

RUN npm install

COPY . .

# tsc runs first (npm run build), so a type error fails the image instead of shipping.
RUN npm run build

# Production stage
FROM nginx:stable-alpine

COPY --from=build /app/dist /usr/share/nginx/html

COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
