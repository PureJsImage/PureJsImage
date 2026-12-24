# A sandbox image with the purejsimage command for every user, and imports in /workspace.
# Put install.sh from the folder above next to this file, then run:
#   docker build --tag purejsimage-sandbox .
#   docker run --rm --network none purejsimage-sandbox purejsimage --version
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

WORKDIR /workspace
COPY install.sh /usr/local/share/purejsimage/install.sh
RUN chown node:node /workspace && sh /usr/local/share/purejsimage/install.sh --project /workspace

USER node
CMD ["bash"]
