#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "TandemSharedSwitch.generated.h"

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FTandemSwitchChanged, bool, bOpened);

UCLASS(ClassGroup=(Tandem), meta=(BlueprintSpawnableComponent))
class UTandemSharedSwitch : public UActorComponent
{
    GENERATED_BODY()
public:
    UTandemSharedSwitch();

    UPROPERTY(BlueprintAssignable)
    FTandemSwitchChanged OnChanged;

    UPROPERTY(ReplicatedUsing=OnRep_Opened, BlueprintReadOnly)
    bool bOpened = false;

    // Invoke from the authoritative interaction path after validating the requesting pawn.
    UFUNCTION(BlueprintCallable, BlueprintAuthorityOnly)
    bool OpenFor(const APawn* RequestingPawn, float MaxDistance);

    virtual void GetLifetimeReplicatedProps(TArray<FLifetimeProperty>& OutLifetimeProps) const override;

private:
    UFUNCTION()
    void OnRep_Opened();
};
