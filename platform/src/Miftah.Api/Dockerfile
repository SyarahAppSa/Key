# syntax=docker/dockerfile:1
# مفتاح: واجهة API والبوابتان. السياق: مجلد platform
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY Directory.Build.props ./
COPY src/Miftah.Api/Miftah.Api.csproj src/Miftah.Api/
# شهادة وسيط شبكة اختيارية للبناء خلف وكيل فحص TLS: docker build --secret id=ca,src=ca.crt
RUN --mount=type=secret,id=ca,required=false if [ -s /run/secrets/ca ]; then export SSL_CERT_FILE=/run/secrets/ca; fi; dotnet restore src/Miftah.Api/Miftah.Api.csproj
COPY src/Miftah.Api/ src/Miftah.Api/
RUN dotnet publish src/Miftah.Api/Miftah.Api.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
# القراءة الضوئية للصور وملفات PDF الممسوحة (عربي + إنجليزي)
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-ara tesseract-ocr-eng poppler-utils curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app .
RUN mkdir -p /data/docs && chown -R app:app /data
USER app
ENV ASPNETCORE_URLS=http://+:8080 Storage__Path=/data/docs DOTNET_gcServer=0
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fs http://localhost:8080/health || exit 1
ENTRYPOINT ["dotnet", "Miftah.Api.dll"]
