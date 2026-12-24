# A Daytona snapshot with the tools of Daytona's own image and purejsimage.
# Put install.sh from the folder above next to this file, then run:
#   daytona-v0 snapshot create purejsimage --dockerfile ./Dockerfile
#   daytona-v0 create --snapshot purejsimage
# For a much smaller snapshot, use ../docker/Dockerfile.
FROM daytonaio/sandbox:0.11.0

USER root
COPY install.sh /usr/local/share/purejsimage/install.sh
RUN sh /usr/local/share/purejsimage/install.sh

USER daytona
