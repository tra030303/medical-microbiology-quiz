# 면역노트 · 비밀번호 보호 배포

사이트: https://tra030303.github.io/medical-microbiology-quiz/immunote/

학습 앱·문제·해설·그림과 편집 원본은 비밀번호로 암호화합니다. 비밀번호는 저장소에 기록하지 않습니다. 잠금 해제는 현재 탭의 sessionStorage에 파생 키를 보관하며, 잠금 버튼은 이 키만 지우고 기존 학습 기록은 유지합니다.

이 변경은 현재 배포를 보호합니다. 이전에 공개된 GitHub 커밋·복사본까지 비공개로 만들지는 않습니다.

## 이후 업데이트

Node.js와 esbuild@0.25.10을 사용합니다. 비밀번호를 환경 변수 IMMUNOTE_PASSWORD로 제공한 뒤 access/build.mjs의 unpack 명령으로 별도 작업 폴더에 복원합니다. 강의 자료를 반영하고 pack 명령으로 새 배포 폴더를 만듭니다. IMMUNOTE_ESBUILD에는 필요하면 esbuild/lib/main.js의 절대 경로를 지정합니다.

    node immunote/access/build.mjs unpack --site immunote --out /workspace/immunote-work
    node immunote/access/build.mjs pack --source /workspace/immunote-work --out /workspace/immunote-publish

암호화한 배포 폴더 전체로 immunote/를 교체합니다. 원본 문제 모듈·그림·복원한 편집 파일을 함께 공개하지 않습니다. 루트의 기존 미생물학 사이트는 유지합니다. 원래 편집 안내 CHAT_UPDATES.md는 암호화한 원본에 포함됩니다.

GitHub Pages 반영 후에는 해당 커밋 SHA의 build·report-build-status·deploy가 모두 성공했는지 확인합니다. 파일 업로드만으로 게시 완료로 판단하지 않습니다. 자동 배포가 시작되지 않으면 연결된 GitHub 계정의 게시 작업으로 새 배포를 실행하고 동일한 암호화 결과가 배포되었는지 확인합니다.
