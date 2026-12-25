# A Vercel Sandbox image with the purejsimage command.
# Put install.sh from the folder above next to this file. In a linked Vercel project, run:
#   vercel vcr login docker
#   vercel vcr build docker . purejsimage-sandbox:latest --push
# When the repository shows Ready, start a sandbox from it:
#   Sandbox.create({ image: 'purejsimage-sandbox:latest' })
# For the image with Python and coding agents, change BASE to vcr.vercel.com/vercel/sandbox/universal:latest
ARG BASE=vcr.vercel.com/vercel/sandbox/node:22
FROM $BASE

COPY install.sh /usr/local/share/purejsimage/install.sh
# The user of these images has an own folder for global npm packages, and it is on the PATH.
RUN sh /usr/local/share/purejsimage/install.sh --prefix "$(npm prefix --global)"
